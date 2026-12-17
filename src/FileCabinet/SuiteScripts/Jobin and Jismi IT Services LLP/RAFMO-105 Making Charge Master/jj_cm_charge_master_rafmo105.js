/**
 * @NApiVersion 2.1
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
 * Description : Shared custom module used by the Making Charge Master validation (jj_ue_mc_chart_validation) and the
 *               Purchase Order / Vendor Bill user event (jj_ue_po_making_charge). The same module and therefore the same
 *               business rules serve Purchase Orders and Vendor Bills. It holds the field/record ID configuration (CFG)
 *               and the rate logic:
 *                 - getItemInfo(itemId)                          : Purity % and Metal Type from the Item Master.
 *                 - getPureRate(metalType, currencyId, tranDate) : latest Daily Metal Rate effective on or before the
 *                                                                  transaction date (returns 0 when none is found).
 *                 - getApprovedMakingCharge(itemId, vendorId, tranDate) : latest APPROVED, active, in-date Making Charge
 *                                                                  record (customrecord_jj_mc_chart) for Item + Vendor.
 *                 - calculateRate(pureRate, purityPct, mcPct, mcPerGram)
 *                       Final Rate = (Pure Rate x Purity%) + (Pure Rate x MC%) + MC per Gram, rounded to 2 decimals.
 *                 - computeLineRate(itemId, vendorId, tranDate, currencyId) : runs the full chain and returns
 *                       { status, rate, mcId, makingCharge, message } where status is one of
 *                       OK | NO_PURITY | NO_METAL_TYPE | NO_METAL_RATE.
 *                       When no approved Making Charge exists for the Item / Vendor / Date the status is still OK and
 *                       Rate = Pure Rate x Purity% (makingCharge = false).
 *               Unapproved and expired Making Charge records are never returned (PO and Vendor Bill alike).
 *               Helpers num(), round() and toDateStr() are also exported.
 *
 * Usage :
 *   define(['./jj_cm_charge_master_rafmo105'], (lib) => {
 *       // works the same for a Purchase Order or a Vendor Bill line
 *       const result = lib.computeLineRate(itemId, vendorId, new Date(), currencyId);
 *       if (result.status === lib.CFG.STATUS.OK) { ... result.rate ... }
 *   });
 *
 * REVISION HISTORY :
 *
 * @version 1.0 RAFMO-105 : 20-November-2026 : Created the initial build by JJ0494
 * @version 1.1 RAFMO-105 : 09-December-2026 : Header and comments updated to cover Vendor Bill usage (no logic change)
 * @version 1.2 RAFMO-105 : 17-December-2026 : Aligned to the JJ coding standard: constants frozen, JSDoc, try/catch and logging (no logic change) by JJ0494
 *
 * *********************************************************************************************************************************
 */
define(['N/search', 'N/format', 'N/log'],
    (search, format, log) => {

        'use strict';

        /**
         * Configuration - confirm every ID against the account.
         */
        const CFG = Object.freeze({
            // Making Charge Master record and fields
            MC: Object.freeze({
                REC: 'customrecord_jj_mc_chart',
                ITEM: 'custrecord_jj_mc_item',
                VENDOR: 'custrecord_jj_mc_vendor',
                PERCENT: 'custrecord_jj_mc_percent',
                PER_GRAM: 'custrecord_jj_mc_pergram',
                PURITY: 'custrecord_jj_mc_purity',   // display copy of Item Purity % (Percent, Store Value checked)
                APPROVED: 'custrecord_jj_mc_approved',
                FROM_DATE: 'custrecord_jj_mc_effective_from',
                TO_DATE: 'custrecord_jj_mc_effective_to'
            }),
            // Item Master fields
            ITEM: Object.freeze({
                PURITY: 'custitem_jj_purity_percent',   // Purity % (e.g. 75 for G18)
                METAL_TYPE: 'custitem_jj_metal_type'    // list/record used by Daily Metal Rate
            }),
            // Daily Metal Rate record and fields
            RATE: Object.freeze({
                REC: 'customrecord_jj_metal_rate',
                METAL: 'custrecord_jj_mr_metal',
                CURRENCY: 'custrecord_jj_mr_currency',
                RATE: 'custrecord_jj_mr_rate',
                EFFDATE: 'custrecord_jj_mr_effdate'
            }),
            // Transaction (Purchase Order / Vendor Bill) record types, header fields and sublist
            TRAN: Object.freeze({
                VENDOR_BILL: 'vendorbill',
                PURCHASE_ORDER: 'purchaseorder',
                ENTITY: 'entity',
                TRANDATE: 'trandate',
                CURRENCY: 'currency',
                SUBLIST_ITEM: 'item',
                ITEM: 'item',
                QUANTITY: 'quantity',
                RATE: 'rate',
                AMOUNT: 'amount'
            }),
            // Status codes returned by computeLineRate
            STATUS: Object.freeze({
                OK: 'OK',
                NO_PURITY: 'NO_PURITY',
                NO_METAL_TYPE: 'NO_METAL_TYPE',
                NO_METAL_RATE: 'NO_METAL_RATE'
            }),
            // User error names
            ERR: Object.freeze({
                INVALID_MAKING_CHARGE: 'JJ_INVALID_MAKING_CHARGE',
                VB_NO_METAL_RATE: 'JJ_VB_NO_METAL_RATE'
            }),
            ROUND_DECIMALS: 2
        });

        /**
         * Converts NetSuite numeric / percent values ("2.0%", "10,000") to a Number.
         * @param {string|number} value
         * @returns {number}
         */
        const num = (value) => {
            try {
                if (value === null || value === undefined || value === '') return 0;
                const n = parseFloat(String(value).replace('%', '').replace(/,/g, ''));
                return isNaN(n) ? 0 : n;
            } catch (err) {
                log.error('error@num', err);
                return 0;
            }
        };

        /**
         * Rounds a number to the configured decimals.
         * @param {number} value
         * @param {number} [decimals]
         * @returns {number}
         */
        const round = (value, decimals) => {
            try {
                const d = (decimals === undefined) ? CFG.ROUND_DECIMALS : decimals;
                const f = Math.pow(10, d);
                return Math.round((value + Number.EPSILON) * f) / f;
            } catch (err) {
                log.error('error@round', err);
                return 0;
            }
        };

        /**
         * Converts a Date to a string in the user's date format (for search filters).
         * @param {Date|string} value
         * @returns {string}
         */
        const toDateStr = (value) => {
            try {
                if (value instanceof Date) {
                    return format.format({ value: value, type: format.Type.DATE });
                }
                return value;
            } catch (err) {
                log.error('error@toDateStr', err);
                throw err;
            }
        };

        /**
         * Gets purity % and metal type from the Item Master.
         * @param {string|number} itemId
         * @returns {{purity: number, metalType: string}}
         */
        const getItemInfo = (itemId) => {
            try {
                const fields = search.lookupFields({
                    type: search.Type.ITEM,
                    id: itemId,
                    columns: [CFG.ITEM.PURITY, CFG.ITEM.METAL_TYPE]
                });
                log.debug('RAFMO-105 getItemInfo raw lookup', JSON.stringify({ itemId: itemId, fields: fields }));
                const metal = fields[CFG.ITEM.METAL_TYPE];
                return {
                    purity: num(fields[CFG.ITEM.PURITY]),
                    metalType: Array.isArray(metal) && metal.length ? metal[0].value : (metal || '')
                };
            } catch (err) {
                log.error('error@getItemInfo', err);
                throw err;
            }
        };

        /**
         * Gets the latest Pure Metal Rate effective on or before the transaction date.
         * jj_lib_rate.getLatestRate can replace the body of this function if preferred.
         * @param {string|number} metalType
         * @param {string|number} currencyId
         * @param {Date|string} tranDate
         * @returns {number} 0 when no rate is found
         */
        const getPureRate = (metalType, currencyId, tranDate) => {
            try {
                log.audit('RAFMO-105 getPureRate input', JSON.stringify({ metalType: metalType, currencyId: currencyId, tranDate: toDateStr(tranDate) }));

                if (!metalType) {
                    log.audit('RAFMO-105 getPureRate no metal type', 'Item metal type is empty');
                    return 0;
                }

                const filters = [
                    [CFG.RATE.METAL, 'anyof', metalType], 'AND',
                    [CFG.RATE.EFFDATE, 'onorbefore', toDateStr(tranDate)], 'AND',
                    ['isinactive', 'is', 'F']
                ];
                if (currencyId) {
                    filters.push('AND');
                    filters.push([CFG.RATE.CURRENCY, 'anyof', currencyId]);
                }

                let rate = 0;
                search.create({
                    type: CFG.RATE.REC,
                    filters: filters,
                    columns: [
                        search.createColumn({ name: CFG.RATE.EFFDATE, sort: search.Sort.DESC }),
                        CFG.RATE.RATE,
                        CFG.RATE.METAL,
                        CFG.RATE.CURRENCY
                    ]
                }).run().each((result) => {
                    log.audit('RAFMO-105 getPureRate rate found', JSON.stringify({
                        id: result.id,
                        rate: result.getValue(CFG.RATE.RATE),
                        metal: result.getText(CFG.RATE.METAL),
                        currency: result.getText(CFG.RATE.CURRENCY),
                        effDate: result.getValue(CFG.RATE.EFFDATE)
                    }));
                    rate = num(result.getValue(CFG.RATE.RATE));
                    return false;
                });

                log.audit('RAFMO-105 getPureRate final rate', rate);
                return rate;
            } catch (err) {
                log.error('error@getPureRate', err);
                throw err;
            }
        };

        /**
         * Gets the APPROVED, effective Making Charge record for Item / Vendor / Date.
         * @param {string|number} itemId
         * @param {string|number} vendorId
         * @param {Date|string} tranDate
         * @returns {{id: string, percent: number, perGram: number}|null}
         */
        const getApprovedMakingCharge = (itemId, vendorId, tranDate) => {
            try {
                const dateStr = toDateStr(tranDate);
                log.audit('RAFMO-105 getApprovedMakingCharge input', JSON.stringify({ itemId: itemId, vendorId: vendorId, date: dateStr }));
                let found = null;
                search.create({
                    type: CFG.MC.REC,
                    filters: [
                        [CFG.MC.ITEM, 'anyof', itemId], 'AND',
                        [CFG.MC.VENDOR, 'anyof', vendorId], 'AND',
                        [CFG.MC.APPROVED, 'is', 'T'], 'AND',
                        ['isinactive', 'is', 'F'], 'AND',
                        [CFG.MC.FROM_DATE, 'onorbefore', dateStr], 'AND',
                        [[CFG.MC.TO_DATE, 'isempty', ''], 'OR', [CFG.MC.TO_DATE, 'onorafter', dateStr]]
                    ],
                    columns: [
                        search.createColumn({ name: CFG.MC.FROM_DATE, sort: search.Sort.DESC }),
                        CFG.MC.PERCENT,
                        CFG.MC.PER_GRAM
                    ]
                }).run().each((result) => {
                    found = {
                        id: result.id,
                        percent: num(result.getValue(CFG.MC.PERCENT)),
                        perGram: num(result.getValue(CFG.MC.PER_GRAM))
                    };
                    return false;
                });
                log.audit('RAFMO-105 getApprovedMakingCharge result', found ? JSON.stringify(found) : 'null (no approved, in-date record for this Item / Vendor / Date)');
                return found;
            } catch (err) {
                log.error('error@getApprovedMakingCharge', err);
                throw err;
            }
        };

        /**
         * Final Rate = (Pure Rate x Purity%) + (Pure Rate x MC%) + MC per Gram
         * @param {number} pureRate
         * @param {number} purityPct
         * @param {number} mcPct
         * @param {number} mcPerGram
         * @returns {number}
         */
        const calculateRate = (pureRate, purityPct, mcPct, mcPerGram) => {
            try {
                const base = pureRate * (purityPct / 100);
                const pctCharge = pureRate * (mcPct / 100);
                return round(base + pctCharge + mcPerGram);
            } catch (err) {
                log.error('error@calculateRate', err);
                throw err;
            }
        };

        /**
         * Computes the rate for one PO / Vendor Bill line.
         * @param {string|number} itemId
         * @param {string|number} vendorId
         * @param {Date|string} tranDate
         * @param {string|number} currencyId
         * @returns {{status: string, rate: (number|undefined), message: (string|undefined), mcId: (string|undefined), makingCharge: (boolean|undefined)}}
         *   status: OK | NO_PURITY | NO_METAL_TYPE | NO_METAL_RATE
         */
        const computeLineRate = (itemId, vendorId, tranDate, currencyId) => {
            try {
                log.audit('RAFMO-105 computeLineRate start', JSON.stringify({ itemId: itemId, vendorId: vendorId, date: toDateStr(tranDate), currencyId: currencyId }));
                const info = getItemInfo(itemId);
                log.debug('RAFMO-105 computeLineRate item info', JSON.stringify(info));
                if (!info.purity) {
                    return { status: CFG.STATUS.NO_PURITY, message: 'Item has no purity %. Rate not calculated.' };
                }
                if (!info.metalType) {
                    return { status: CFG.STATUS.NO_METAL_TYPE, message: 'Item has no Metal Type. Rate not calculated.' };
                }
                const pureRate = getPureRate(info.metalType, currencyId, tranDate);
                if (!pureRate) {
                    return { status: CFG.STATUS.NO_METAL_RATE, message: 'No Daily Pure Metal Rate found on or before the transaction date.' };
                }
                const mc = getApprovedMakingCharge(itemId, vendorId, tranDate);
                if (!mc) {
                    // Vendor has no approved Making Charge record for this item: rate = Pure Rate x Purity% only
                    const baseRate = calculateRate(pureRate, info.purity, 0, 0);
                    log.audit('RAFMO-105 computeLineRate OK (no making charge)', JSON.stringify({ itemId: itemId, vendorId: vendorId, pureRate: pureRate, purity: info.purity, rate: baseRate }));
                    return { status: CFG.STATUS.OK, rate: baseRate, makingCharge: false, message: 'No approved Making Charge for this Item/Vendor/Date. Rate = Pure Rate x Purity%.' };
                }
                const rate = calculateRate(pureRate, info.purity, mc.percent, mc.perGram);
                log.audit('RAFMO-105 computeLineRate OK', JSON.stringify({ itemId: itemId, vendorId: vendorId, pureRate: pureRate, purity: info.purity, mc: mc, rate: rate }));
                return { status: CFG.STATUS.OK, rate: rate, mcId: mc.id, makingCharge: true };
            } catch (err) {
                log.error('error@computeLineRate', err);
                throw err;
            }
        };

        return {
            CFG: CFG,
            num: num,
            round: round,
            toDateStr: toDateStr,
            getItemInfo: getItemInfo,
            getPureRate: getPureRate,
            getApprovedMakingCharge: getApprovedMakingCharge,
            calculateRate: calculateRate,
            computeLineRate: computeLineRate
        };
    });