/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * *********************************************************************************************************************************
 *
 * Rafmoh Bullion NS IN
 *
 * RAFMO-105 : Making Charge Master and Purity-Based Item Rate Calculation with Percentage and Per-Gram Charges
 *
 * *********************************************************************************************************************************
 *
 * Author : Jobin and Jismi IT Services
 *
 * Date Created : 20-November-2026
 *
 * COPYRIGHT © 2026 Jobin & Jismi IT Services LLP.
 * All rights reserved. This script is a proprietary product of Jobin & Jismi IT Services LLP and is protected by copyright
 * law and international treaties. Unauthorized reproduction or distribution of this script, or any portion of it,
 * may result in severe civil and criminal penalties and will be prosecuted to the maximum extent possible under law.
 *
 * Description : Purchase Order and Vendor Bill user event script and the authoritative server-side check for the making
 *               charge rate. One script, deployed on both record types:
 *                 - Purchase Order : existing deployment
 *                 - Vendor Bill    : customdeploy_jj_ue_po_mc_vendor_bill
 *               On create / edit / copy (beforeSubmit) it recalculates the rate and amount (rate x quantity) of every item
 *               line using the Daily Pure Metal Rate, Item Purity % and the APPROVED, effective Making Charge record for
 *               Item + Vendor + Transaction Date:
 *                   Final Rate = (Pure Rate x Purity%) + (Pure Rate x MC%) + MC per Gram
 *               Unapproved and expired Making Charge records are never applied. If the vendor has no approved record for
 *               the item the rate is Pure Rate x Purity% only.
 *               Lines that cannot be priced (no purity or metal type) are left unchanged and the reason is written to the
 *               Execution Log. Only the Items sublist is priced (not the Expense sublist).
 *               Purchase Order : a line with no Daily Metal Rate is left unchanged (logged only).
 *               Vendor Bill    : a line with purity + metal type but no Daily Metal Rate blocks the save with error
 *                                JJ_VB_NO_METAL_RATE (BLOCK_VB_ON_NO_RATE), so a bill is never saved with a stale or
 *                                manual rate. Bills created from a PO are re-priced as 'create'.
 *               All calculation logic is in the shared library jj_cm_charge_master_rafmo105.
 *
 * REVISION HISTORY :
 *
 * @version 1.0 RAFMO-105 : 20-November-2026 : Created the initial build by JJ0494
 * @version 1.1 RAFMO-105 : 09-December-2026 : Added Vendor Bill support in the same script
 * @version 1.2 RAFMO-105 : 17-December-2026 : Aligned to the JJ coding standard: JSDoc, try/catch, helper functions and logging (no logic change) by JJ0494
 *
 * *********************************************************************************************************************************
 */
define(['./jj_cm_charge_master_rafmo105', 'N/error', 'N/log'],
    (lib, error, log) => {

        'use strict';

        const TRAN = lib.CFG.TRAN;
        const STATUS = lib.CFG.STATUS;

        // Vendor Bill only: block the save when a metal item has no Daily Metal Rate. Set to false for PO-identical behaviour.
        const BLOCK_VB_ON_NO_RATE = true;

        /**
         * Sets the calculated rate and amount on one item line.
         * @param {Record} rec
         * @param {number} line
         * @param {Object} result - result of lib.computeLineRate (status OK)
         * @returns {{quantity: number, amount: number}}
         */
        const applyRateToLine = (rec, line, result) => {
            try {
                const quantity = lib.num(rec.getSublistValue({ sublistId: TRAN.SUBLIST_ITEM, fieldId: TRAN.QUANTITY, line: line }));
                const amount = lib.round(result.rate * quantity);

                rec.setSublistValue({ sublistId: TRAN.SUBLIST_ITEM, fieldId: TRAN.RATE, line: line, value: result.rate });
                rec.setSublistValue({ sublistId: TRAN.SUBLIST_ITEM, fieldId: TRAN.AMOUNT, line: line, value: amount });

                return { quantity: quantity, amount: amount };
            } catch (err) {
                log.error('error@applyRateToLine', err);
                throw err;
            }
        };

        /**
         * Prices every item line and returns the lines that must block a Vendor Bill save.
         * @param {Record} rec
         * @param {string} recType - 'purchaseorder' | 'vendorbill'
         * @param {string} label - 'PO' | 'VB'
         * @returns {string[]} blocking messages (empty when nothing blocks)
         */
        const priceLines = (rec, recType, label) => {
            try {
                const blocked = [];
                const vendorId = rec.getValue({ fieldId: TRAN.ENTITY });
                const tranDate = rec.getValue({ fieldId: TRAN.TRANDATE });
                const currencyId = rec.getValue({ fieldId: TRAN.CURRENCY });
                const lineCount = rec.getLineCount({ sublistId: TRAN.SUBLIST_ITEM });

                log.debug(`RAFMO-105 ${label} header values`, JSON.stringify({
                    vendor: vendorId,
                    date: String(tranDate),
                    currency: currencyId,
                    lines: lineCount
                }));

                if (!vendorId || !tranDate) {
                    log.audit('RAFMO-105 Making Charge skipped', 'Vendor or Transaction Date is missing');
                    return blocked;
                }

                const cache = {};

                for (let i = 0; i < lineCount; i++) {

                    const itemId = rec.getSublistValue({ sublistId: TRAN.SUBLIST_ITEM, fieldId: TRAN.ITEM, line: i });

                    if (!itemId) {
                        continue;
                    }

                    if (!cache[itemId]) {
                        cache[itemId] = lib.computeLineRate(itemId, vendorId, tranDate, currencyId);
                    }

                    const result = cache[itemId];

                    if (result.status === STATUS.OK) {

                        const applied = applyRateToLine(rec, i, result);

                        log.audit('RAFMO-105 Rate applied', JSON.stringify({
                            record: recType,
                            line: i + 1,
                            item: itemId,
                            quantity: applied.quantity,
                            rate: result.rate,
                            amount: applied.amount,
                            makingChargeId: result.mcId || null
                        }));

                    } else {

                        log.audit(`RAFMO-105 ${label} line not auto-priced`, JSON.stringify({
                            line: i + 1,
                            item: itemId,
                            status: result.status,
                            message: result.message || ''
                        }));

                        if (recType === TRAN.VENDOR_BILL && BLOCK_VB_ON_NO_RATE && result.status === STATUS.NO_METAL_RATE) {
                            blocked.push(`Line ${i + 1}: ${result.message}`);
                        }
                    }
                }

                return blocked;
            } catch (err) {
                log.error('error@priceLines', err);
                return [];   // pricing errors are logged only, the save continues
            }
        };

        /**
         * Recalculates rate and amount of every item line before the record is saved.
         * @param {Object} scriptContext
         * @param {Record} scriptContext.newRecord - New record
         * @param {string} scriptContext.type - Trigger type
         * @returns {void}
         */
        const beforeSubmit = (scriptContext) => {
            try {
                const rec = scriptContext.newRecord;
                const recType = rec.type;   // 'purchaseorder' | 'vendorbill'
                const label = (recType === TRAN.VENDOR_BILL) ? 'VB' : 'PO';

                log.audit(`RAFMO-105 ${label} making charge UE fired`, `type: ${scriptContext.type}`);

                if (['create', 'edit', 'copy'].indexOf(scriptContext.type) === -1) {
                    return;
                }

                const blocked = priceLines(rec, recType, label);

                if (blocked.length) {
                    log.audit(`RAFMO-105 ${label} save blocked`, blocked.join(' | '));
                    throw error.create({
                        name: lib.CFG.ERR.VB_NO_METAL_RATE,
                        message: blocked.join(' | '),
                        notifyOff: true
                    });
                }
            } catch (err) {
                log.error('error@beforeSubmit', err);
                throw err;   // the Vendor Bill block must stop the save
            }
        };

        return { beforeSubmit };

    });