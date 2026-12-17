/**
 * @NApiVersion 2.1
 * @NScriptType ClientScript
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
 * Description : Purchase Order client script (create / edit) that calculates the item line rate and amount live in the
 *               browser using jj_cm_charge_master_rafmo105. Only APPROVED, effective Making Charge records are used.
 *                 - postSourcing (item)           : calculates the rate after item sourcing so it is not overwritten;
 *                                                   alerts when Vendor/Date is missing or no rate / making charge exists.
 *                 - fieldChanged (quantity)       : updates the line amount.
 *                 - fieldChanged (entity, trandate, currency) : recalculates all item lines.
 *                 - validateLine                  : re-verifies the rate before the line is committed.
 *                 - saveRecord                    : blocks save with a "Rate mismatch" alert when a priced line differs
 *                                                   from the calculated making charge rate (tolerance 0.005).
 *
 * REVISION HISTORY :
 *
 * @version 1.0 RAFMO-105 : 20-November-2026 : Created the initial build by JJ0494
 * @version 1.1 RAFMO-105 : 17-December-2026 : Aligned to the JJ coding standard: JSDoc, try/catch, constants and logging, empty entry points removed (no logic change) by JJ0494
 *
 * *********************************************************************************************************************************
 */
define(['N/ui/dialog', 'N/log', './jj_cm_charge_master_rafmo105'],
    (dialog, log, lib) => {

        'use strict';

        const TRAN = lib.CFG.TRAN;
        const STATUS = lib.CFG.STATUS;

        // Header fields that trigger a recalculation of all lines
        const RECALC_FIELDS = [TRAN.ENTITY, TRAN.TRANDATE, TRAN.CURRENCY];

        // Rate comparison tolerance used on save
        const RATE_TOLERANCE = 0.005;

        let isRecalculating = false;   // guard against re-entrant events

        /**
         * Function to be executed after page is initialized.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.currentRecord - Current form record
         * @param {string} scriptContext.mode - The mode in which the record is being accessed (create, copy, or edit)
         * @returns {void}
         */
        const pageInit = (scriptContext) => {
            try {
                log.debug('RAFMO-105 PO pageInit', `client script loaded, mode: ${scriptContext.mode}`);
            } catch (err) {
                log.error('error@pageInit', err);
            }
        };

        /**
         * Calculates and sets rate and amount on the currently selected item line.
         * @param {Record} rec - current record
         * @param {boolean} alertOnMissing - show a dialog when vendor/date or a rate/charge is missing
         * @param {Object} [cache] - optional per-run cache of computed rates keyed by item id
         * @returns {void}
         */
        const applyToCurrentLine = (rec, alertOnMissing, cache) => {
            try {
                const itemId = rec.getCurrentSublistValue({ sublistId: TRAN.SUBLIST_ITEM, fieldId: TRAN.ITEM });
                const vendorId = rec.getValue({ fieldId: TRAN.ENTITY });
                const tranDate = rec.getValue({ fieldId: TRAN.TRANDATE });
                const currencyId = rec.getValue({ fieldId: TRAN.CURRENCY });
                log.debug('RAFMO-105 PO applyToCurrentLine', JSON.stringify({ itemId: itemId, vendorId: vendorId, date: String(tranDate), currencyId: currencyId }));
                if (!itemId) return;

                if (!vendorId || !tranDate) {
                    if (alertOnMissing) {
                        dialog.alert({
                            title: 'Making Charge',
                            message: 'Select the Vendor and Date before adding items so the rate can be calculated.'
                        });
                    }
                    return;
                }

                let result;
                if (cache && cache[itemId]) {
                    result = cache[itemId];
                } else {
                    result = lib.computeLineRate(itemId, vendorId, tranDate, currencyId);
                    if (cache) cache[itemId] = result;
                }
                log.debug('RAFMO-105 PO applyToCurrentLine result', JSON.stringify(result));
                if (result.status !== STATUS.OK) {
                    // Unapproved / missing making charge is never applied
                    if (alertOnMissing && result.status !== STATUS.NO_PURITY) {
                        dialog.alert({ title: 'Making Charge', message: result.message });
                    }
                    return;
                }

                const quantity = lib.num(rec.getCurrentSublistValue({ sublistId: TRAN.SUBLIST_ITEM, fieldId: TRAN.QUANTITY }));
                isRecalculating = true;
                try {
                    rec.setCurrentSublistValue({
                        sublistId: TRAN.SUBLIST_ITEM,
                        fieldId: TRAN.RATE,
                        value: result.rate,
                        ignoreFieldChange: true
                    });
                    rec.setCurrentSublistValue({
                        sublistId: TRAN.SUBLIST_ITEM,
                        fieldId: TRAN.AMOUNT,
                        value: lib.round(result.rate * quantity),
                        ignoreFieldChange: true
                    });
                } finally {
                    isRecalculating = false;
                }
            } catch (err) {
                log.error('error@applyToCurrentLine', err);
                throw err;
            }
        };

        /**
         * Recalculates every item line (used when vendor, date or currency changes).
         * @param {Record} rec - current record
         * @returns {void}
         */
        const recalculateAllLines = (rec) => {
            try {
                const cache = {};
                const lineCount = rec.getLineCount({ sublistId: TRAN.SUBLIST_ITEM });
                for (let i = 0; i < lineCount; i++) {
                    rec.selectLine({ sublistId: TRAN.SUBLIST_ITEM, line: i });
                    applyToCurrentLine(rec, false, cache);
                    isRecalculating = true;   // skip validateLine's second calculation on commit
                    try {
                        rec.commitLine({ sublistId: TRAN.SUBLIST_ITEM });
                    } finally {
                        isRecalculating = false;
                    }
                }
            } catch (err) {
                log.error('error@recalculateAllLines', err);
                throw err;
            }
        };

        /**
         * Function to be executed when field is changed.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.currentRecord - Current form record
         * @param {string} scriptContext.sublistId - Sublist name
         * @param {string} scriptContext.fieldId - Field name
         * @returns {void}
         */
        const fieldChanged = (scriptContext) => {
            try {
                if (isRecalculating) return;
                const rec = scriptContext.currentRecord;

                if (scriptContext.sublistId === TRAN.SUBLIST_ITEM && scriptContext.fieldId === TRAN.QUANTITY) {
                    applyToCurrentLine(rec, false);
                    return;
                }
                if (!scriptContext.sublistId && RECALC_FIELDS.indexOf(scriptContext.fieldId) !== -1) {
                    recalculateAllLines(rec);
                }
            } catch (err) {
                log.error('error@fieldChanged', err);
            }
        };

        /**
         * Function to be executed when field is slaved.
         * Runs after item sourcing, so the calculated rate is not overwritten.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.currentRecord - Current form record
         * @param {string} scriptContext.sublistId - Sublist name
         * @param {string} scriptContext.fieldId - Field name
         * @returns {void}
         */
        const postSourcing = (scriptContext) => {
            try {
                if (scriptContext.sublistId === TRAN.SUBLIST_ITEM && scriptContext.fieldId === TRAN.ITEM) {
                    log.debug('RAFMO-105 PO postSourcing', 'item');
                    applyToCurrentLine(scriptContext.currentRecord, true);
                }
            } catch (err) {
                log.error('error@postSourcing', err);
            }
        };

        /**
         * Validation function to be executed when sublist line is committed.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.currentRecord - Current form record
         * @param {string} scriptContext.sublistId - Sublist name
         * @returns {boolean} Return true if sublist line is valid
         */
        const validateLine = (scriptContext) => {
            try {
                if (isRecalculating) return true;   // line already calculated by recalculateAllLines
                if (scriptContext.sublistId === TRAN.SUBLIST_ITEM) {
                    applyToCurrentLine(scriptContext.currentRecord, false);
                }
            } catch (err) {
                log.error('error@validateLine', err);
            }
            return true;
        };

        /**
         * Validation function to be executed when record is saved.
         * Verifies that every priced line matches the calculated making charge rate.
         *
         * @param {Object} scriptContext
         * @param {Record} scriptContext.currentRecord - Current form record
         * @returns {boolean} Return true if record is valid
         */
        const saveRecord = (scriptContext) => {
            try {
                const rec = scriptContext.currentRecord;
                const vendorId = rec.getValue({ fieldId: TRAN.ENTITY });
                const tranDate = rec.getValue({ fieldId: TRAN.TRANDATE });
                const currencyId = rec.getValue({ fieldId: TRAN.CURRENCY });
                if (!vendorId || !tranDate) return true;

                const cache = {};   // one calculation per item for this save
                const lineCount = rec.getLineCount({ sublistId: TRAN.SUBLIST_ITEM });
                for (let i = 0; i < lineCount; i++) {
                    const itemId = rec.getSublistValue({
                        sublistId: TRAN.SUBLIST_ITEM,
                        fieldId: TRAN.ITEM,
                        line: i
                    });
                    if (!itemId) continue;

                    if (!cache[itemId]) {
                        cache[itemId] = lib.computeLineRate(itemId, vendorId, tranDate, currencyId);
                    }
                    const result = cache[itemId];
                    if (result.status !== STATUS.OK) continue;

                    const rate = lib.num(rec.getSublistValue({
                        sublistId: TRAN.SUBLIST_ITEM,
                        fieldId: TRAN.RATE,
                        line: i
                    }));
                    if (Math.abs(rate - result.rate) > RATE_TOLERANCE) {
                        log.audit('RAFMO-105 PO save refused', `Line ${i + 1}: rate ${rate}, calculated ${result.rate}`);
                        dialog.alert({
                            title: 'Rate mismatch',
                            message: `Line ${i + 1}: rate ${rate} does not match the calculated making charge rate ${result.rate}. Please re-select the item or correct the rate.`
                        });
                        return false;
                    }
                }
            } catch (err) {
                log.error('error@saveRecord', err);
            }
            return true;
        };

        return {
            pageInit: pageInit,
            fieldChanged: fieldChanged,
            postSourcing: postSourcing,
            validateLine: validateLine,
            saveRecord: saveRecord
        };

    });