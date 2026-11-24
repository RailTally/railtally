# test-fixtures

**Sanitized** sample data for importer tests: spreadsheets and JMRI files. Real names of private sellers and similar personal details must be replaced with fakes before anything is committed. Unsanitized originals go in `test-fixtures/private/`, which is gitignored.

## Files

| File | What it is |
|---|---|
| `model-rr-inventory.xlsx` | A real N-scale collection workbook (locomotives, rolling stock with preorder blocks beside the main tables, track, invoices, layout-planning sheets). Sanitized by editing the XML inside the file so Excel's cached formula results survive: private sellers' names replaced with "Private Seller A/B/C" and "ExampleSeller99", order numbers replaced with same-shape fakes (consistent between the invoice and preorder sheets), document author cleared. Prices, product names and notes are original. |
