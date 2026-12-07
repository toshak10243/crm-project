# Finance reference mapping

The local PHP reference `admn.digiinksolutions.com` was inspected as design input, without executing its PHP or connecting to its database.

- `admin/quotations/add-quotation.php`: customer/prepared-by/date fields, previous-quotation copying, dynamic scope sections, line items, discount before GST and payment terms. These map to the existing CRM quotation builder.
- `admin/quotations/pdf-template.php`: compact bordered GST/Tally presentation, mapped to Classic GST / Tally.
- `admin/quotations/pdf-template-2.php`: branded proposal with detailed scope, mapped to Detailed proposal.
- `admin/invoice/add-invoice-form.php`: invoice date, reference, buyer order, delivery note, dispatch document/method, payment terms, other references, destination, delivery terms and customer state, added to CRM invoice particulars.
- `admin/invoice/invoice-pdf-template.php`: billing, GST, bank details and authorized signatory, rendered using the workspace's saved seller snapshot.

These are adapted React layouts, not a PHP runtime or a claim of pixel-identical PDF output. Template choice is stored on each quotation/invoice, with existing documents defaulting to Classic. Both layouts share server-calculated amounts and tenant access controls. Bank/company fields remain controlled through workspace Settings. Existing quotation-to-invoice action remains available; standalone invoice creation is preserved.

Uploaded PHP vendor libraries, credentials, customer data, logos and hardcoded business identity were not copied into the CRM or committed. Local cleanup backups remain under the ignored `.backups/` directory. Root task commands were restored; obsolete root review notes were removed rather than presented as current documentation.
