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
 * Author : Jobin and Jismi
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
 * *********************************************************************************************************************************
 */
define(['./jj_cm_charge_master_rafmo105', 'N/error', 'N/log'],
    /**
     * @param lib
     * @param error
     * @param log
     */
    (lib, error, log) => {

        // Vendor Bill only: block the save when a metal item has no Daily Metal Rate. Set to false for PO-identical behaviour.
        const BLOCK_VB_ON_NO_RATE = true;

        const beforeLoad = (scriptContext) => {

        }

        /**
         * @param {Object} scriptContext
         * @param {Record} scriptContext.newRecord - New record
         * @param {Record} scriptContext.oldRecord - Old record
         * @param {string} scriptContext.type - Trigger type
         */
        const beforeSubmit = (scriptContext) => {

            let rec = scriptContext.newRecord;
            let recType = rec.type;   // 'purchaseorder' | 'vendorbill'
            let label = (recType === 'vendorbill') ? 'VB' : 'PO';

            log.audit(label + ' making charge UE fired', 'type: ' + scriptContext.type);

            if (['create', 'edit', 'copy'].indexOf(scriptContext.type) === -1) {
                return;
            }

            let blocked = [];

            try {

                let vendorId = rec.getValue({ fieldId: 'entity' });
                let tranDate = rec.getValue({ fieldId: 'trandate' });
                let currencyId = rec.getValue({ fieldId: 'currency' });

                log.audit(label + ' header values', JSON.stringify({
                    vendor: vendorId,
                    date: String(tranDate),
                    currency: currencyId,
                    lines: rec.getLineCount({ sublistId: 'item' })
                }));

                if (!vendorId || !tranDate) {
                    log.audit('Making Charge Skipped', 'Vendor or Transaction Date is missing');
                    return;
                }

                let cache = {};
                let lineCount = rec.getLineCount({ sublistId: 'item' });

                for (let i = 0; i < lineCount; i++) {

                    let itemId = rec.getSublistValue({ sublistId: 'item', fieldId: 'item', line: i });

                    if (!itemId) {
                        continue;
                    }

                    if (!cache[itemId]) {
                        cache[itemId] = lib.computeLineRate(itemId, vendorId, tranDate, currencyId);
                    }

                    let result = cache[itemId];

                    if (result.status === 'OK') {

                        let quantity = lib.num(rec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: i }));
                        let amount = lib.round(result.rate * quantity);

                        rec.setSublistValue({ sublistId: 'item', fieldId: 'rate', line: i, value: result.rate });
                        rec.setSublistValue({ sublistId: 'item', fieldId: 'amount', line: i, value: amount });

                        log.audit('Rate Applied', JSON.stringify({
                            record: recType,
                            line: i + 1,
                            item: itemId,
                            quantity: quantity,
                            rate: result.rate,
                            amount: amount,
                            makingChargeId: result.mcId || null
                        }));

                    } else {

                        log.audit(label + ' line not auto-priced', JSON.stringify({
                            line: i + 1,
                            item: itemId,
                            status: result.status,
                            message: result.message || ''
                        }));

                        if (recType === 'vendorbill' && BLOCK_VB_ON_NO_RATE && result.status === 'NO_METAL_RATE') {
                            blocked.push('Line ' + (i + 1) + ': ' + result.message);
                        }
                    }
                }

            } catch (e) {

                log.error('error @ beforeSubmit', (e && e.name) + ': ' + (e && e.message) + ' | ' + (e && e.stack));
            }

            // thrown outside the try/catch so the block is not swallowed
            if (blocked.length) {
                throw error.create({
                    name: 'JJ_VB_NO_METAL_RATE',
                    message: blocked.join(' | '),
                    notifyOff: true
                });
            }
        };

        const afterSubmit = (scriptContext) => {

        }

        return { beforeLoad, beforeSubmit, afterSubmit }

    });