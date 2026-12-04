-- BagCheck M5: Report and Admin (ADR-014).

-- Area admins may delete an Area that no Lot has used (prototype "Delete"; spec test 9).
-- area_guard still refuses deleting an Area in use (retire it instead), and evidence_record's
-- foreign key backs that up. Every delete is audited by area_audit (before = the old row).
GRANT DELETE ON area TO bagcheck_api;
