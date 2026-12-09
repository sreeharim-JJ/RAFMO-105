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
 *
 * *********************************************************************************************************************************
 */
define(['./jj_cm_charge_master_rafmo105', 'N/search', 'N/error', 'N/log'],
    (lib, search, error, log) => {

        const MC = lib.CFG.MC;

        const fail = (message) => {
            throw error.create({ name: 'JJ_INVALID_MAKING_CHARGE', message: message, notifyOff: true });
        };

        const beforeLoad = (scriptContext) => {};

        const beforeSubmit = (scriptContext) => {

            if (['create', 'edit', 'copy'].indexOf(scriptContext.type) === -1) {
                return;
            }

            let rec = scriptContext.newRecord;

            let itemId = rec.getValue({ fieldId: MC.ITEM });
            let vendorId = rec.getValue({ fieldId: MC.VENDOR });
            let fromDate = rec.getValue({ fieldId: MC.FROM_DATE });
            let toDate = rec.getValue({ fieldId: MC.TO_DATE });
            let pct = lib.num(rec.getValue({ fieldId: MC.PERCENT }));
            let perGram = lib.num(rec.getValue({ fieldId: MC.PER_GRAM }));
            let approved = rec.getValue({ fieldId: MC.APPROVED }) === true || rec.getValue({ fieldId: MC.APPROVED }) === 'T';

            log.audit('MC validation', JSON.stringify({
                id: rec.id, item: itemId, vendor: vendorId, from: String(fromDate), to: String(toDate),
                pct: pct, perGram: perGram, approved: approved
            }));

            // 1. mandatory fields
            if (!itemId || !vendorId || !fromDate) {
                fail('Item, Vendor and Effective From are required on a Making Charge record.');
            }

            // 2. date range
            if (toDate && toDate.getTime() < fromDate.getTime()) {
                fail('Effective To cannot be earlier than Effective From.');
            }

            // 3. value ranges
            if (pct < 0 || pct > 100) {
                fail('Making Charge % must be between 0 and 100.');
            }
            if (perGram < 0) {
                fail('Making Charge per Gram cannot be negative.');
            }

            // 4. something to charge
            if (pct <= 0 && perGram <= 0) {
                fail('Enter a Making Charge % or a Making Charge per Gram (or both). Both cannot be zero.');
            }

            // 5. no overlapping approved records for the same Item + Vendor
            if (approved) {
                let filters = [
                    [MC.ITEM, 'anyof', itemId], 'AND',
                    [MC.VENDOR, 'anyof', vendorId], 'AND',
                    [MC.APPROVED, 'is', 'T'], 'AND',
                    ['isinactive', 'is', 'F'], 'AND',
                    [[MC.TO_DATE, 'isempty', ''], 'OR', [MC.TO_DATE, 'onorafter', lib.toDateStr(fromDate)]]
                ];
                if (toDate) {
                    filters.push('AND');
                    filters.push([MC.FROM_DATE, 'onorbefore', lib.toDateStr(toDate)]);
                }
                if (scriptContext.type === 'edit' && rec.id) {
                    filters.push('AND');
                    filters.push(['internalidnumber', 'notequalto', rec.id]);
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
                    fail('An approved Making Charge record already exists for this Item and Vendor that overlaps these dates '
                        + '(internal id ' + clash.id + ', ' + clash.from + ' to ' + clash.to + '). '
                        + 'End-date that record first or change the dates.');
                }
            }
        };

        const afterSubmit = (scriptContext) => {};

        return { beforeLoad, beforeSubmit, afterSubmit };
    });