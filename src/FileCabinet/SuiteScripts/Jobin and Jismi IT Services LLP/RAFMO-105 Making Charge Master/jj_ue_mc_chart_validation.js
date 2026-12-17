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
 * Description : Making Charge Master (customrecord_jj_mc_chart) validation. Stops invalid making charge configurations
 *               from being saved, so the Purchase Order and Vendor Bill rate logic (jj_ue_po_making_charge) only ever sees
 *               clean data. Deployed on the Making Charge Master record only.
 *               On create / edit / copy (beforeSubmit) it checks:
 *                 1. Item, Vendor and Effective From are filled.
 *                 2. Effective To (when given) is not before Effective From.
 *                 3. Making Charge % is between 0 and 100, Making Charge per Gram is not negative.
 *                 4. At least one of Making Charge % / per Gram is greater than 0.
 *                 5. An APPROVED record must not overlap another active APPROVED record for the same Item + Vendor,
 *                    so a Purchase Order or Vendor Bill line always resolves to one applicable record.
 *               Unapproved records are only checked for 1-4 (they can overlap; they are never applied anyway).
 *               Violations raise error JJ_INVALID_MAKING_CHARGE.
 *               Note: inline editing (xedit) does not run this check; disable inline editing on the record type if needed.
 *
 * REVISION HISTORY :
 *
 * @version 1.0 RAFMO-105 : 20-November-2026 : Making Charge record validation
 * @version 1.1 RAFMO-105 : 09-December-2026 : Header updated with Vendor Bill coverage (no logic change)
 * @version 1.2 RAFMO-105 : 17-December-2026 : Aligned to the JJ coding standard: JSDoc, try/catch, helper functions and logging (no logic change) by JJ0494
 *
 * *********************************************************************************************************************************
 */
define(['./jj_cm_charge_master_rafmo105', 'N/search', 'N/error', 'N/log'],
    (lib, search, error, log) => {

        'use strict';

        const MC = lib.CFG.MC;
        const ERR = lib.CFG.ERR;

        /**
         * Raises a user error that stops the save.
         * @param {string} message
         * @returns {void}
         */
        const fail = (message) => {
            throw error.create({ name: ERR.INVALID_MAKING_CHARGE, message: message, notifyOff: true });
        };

        /**
         * Reads the Making Charge values from the record.
         * @param {Record} rec
         * @returns {{id: *, itemId: *, vendorId: *, fromDate: Date, toDate: Date, pct: number, perGram: number, approved: boolean}}
         */
        const readValues = (rec) => {
            try {
                const approvedValue = rec.getValue({ fieldId: MC.APPROVED });
                return {
                    id: rec.id,
                    itemId: rec.getValue({ fieldId: MC.ITEM }),
                    vendorId: rec.getValue({ fieldId: MC.VENDOR }),
                    fromDate: rec.getValue({ fieldId: MC.FROM_DATE }),
                    toDate: rec.getValue({ fieldId: MC.TO_DATE }),
                    pct: lib.num(rec.getValue({ fieldId: MC.PERCENT })),
                    perGram: lib.num(rec.getValue({ fieldId: MC.PER_GRAM })),
                    approved: approvedValue === true || approvedValue === 'T'
                };
            } catch (err) {
                log.error('error@readValues', err);
                throw err;
            }
        };

        /**
         * Checks rules 1-4: mandatory fields, date range, value ranges and something to charge.
         * @param {{itemId: *, vendorId: *, fromDate: Date, toDate: Date, pct: number, perGram: number}} values
         * @returns {void}
         */
        const validateBasic = (values) => {
            try {
                // 1. mandatory fields
                if (!values.itemId || !values.vendorId || !values.fromDate) {
                    fail('Item, Vendor and Effective From are required on a Making Charge record.');
                }

                // 2. date range
                if (values.toDate && values.toDate.getTime() < values.fromDate.getTime()) {
                    fail('Effective To cannot be earlier than Effective From.');
                }

                // 3. value ranges
                if (values.pct < 0 || values.pct > 100) {
                    fail('Making Charge % must be between 0 and 100.');
                }
                if (values.perGram < 0) {
                    fail('Making Charge per Gram cannot be negative.');
                }

                // 4. something to charge
                if (values.pct <= 0 && values.perGram <= 0) {
                    fail('Enter a Making Charge % or a Making Charge per Gram (or both). Both cannot be zero.');
                }
            } catch (err) {
                log.error('error@validateBasic', err);
                throw err;
            }
        };

        /**
         * Checks rule 5: no overlapping approved records for the same Item + Vendor.
         * @param {{id: *, itemId: *, vendorId: *, fromDate: Date, toDate: Date}} values
         * @param {string} type - trigger type
         * @returns {void}
         */
        const validateOverlap = (values, type) => {
            try {
                const filters = [
                    [MC.ITEM, 'anyof', values.itemId], 'AND',
                    [MC.VENDOR, 'anyof', values.vendorId], 'AND',
                    [MC.APPROVED, 'is', 'T'], 'AND',
                    ['isinactive', 'is', 'F'], 'AND',
                    [[MC.TO_DATE, 'isempty', ''], 'OR', [MC.TO_DATE, 'onorafter', lib.toDateStr(values.fromDate)]]
                ];
                if (values.toDate) {
                    filters.push('AND');
                    filters.push([MC.FROM_DATE, 'onorbefore', lib.toDateStr(values.toDate)]);
                }
                if (type === 'edit' && values.id) {
                    filters.push('AND');
                    filters.push(['internalidnumber', 'notequalto', values.id]);
                }

                let clash = null;
                search.create({
                    type: MC.REC,
                    filters: filters,
                    columns: [MC.FROM_DATE, MC.TO_DATE]
                }).run().each((r) => {
                    clash = {
                        id: r.id,
                        from: r.getValue(MC.FROM_DATE),
                        to: r.getValue(MC.TO_DATE) || 'open ended'
                    };
                    return false;
                });

                if (clash) {
                    log.audit('RAFMO-105 MC overlap refused', JSON.stringify({ id: values.id, clash: clash }));
                    fail(`An approved Making Charge record already exists for this Item and Vendor that overlaps these dates (internal id ${clash.id}, ${clash.from} to ${clash.to}). End-date that record first or change the dates.`);
                }
            } catch (err) {
                log.error('error@validateOverlap', err);
                throw err;
            }
        };

        /**
         * Validates the Making Charge record before it is saved.
         * @param {Object} scriptContext
         * @param {Record} scriptContext.newRecord - New record
         * @param {string} scriptContext.type - Trigger type
         * @returns {void}
         */
        const beforeSubmit = (scriptContext) => {
            try {
                if (['create', 'edit', 'copy'].indexOf(scriptContext.type) === -1) {
                    return;
                }

                const values = readValues(scriptContext.newRecord);

                log.audit('RAFMO-105 MC validation', JSON.stringify({
                    id: values.id, item: values.itemId, vendor: values.vendorId, from: String(values.fromDate),
                    to: String(values.toDate), pct: values.pct, perGram: values.perGram, approved: values.approved
                }));

                validateBasic(values);

                if (values.approved) {
                    validateOverlap(values, scriptContext.type);
                }
            } catch (err) {
                log.error('error@beforeSubmit', err);
                throw err;   // validation errors must stop the save
            }
        };

        return { beforeSubmit };
    });