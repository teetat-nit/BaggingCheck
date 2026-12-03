-- BagCheck M2: Area access guard support (ADR-010).
--
-- Row-Level Security hides another Area's Lot completely, so an SB operator scanning a GR bag
-- would get "not found". The spec wants 403 AREA_MISMATCH instead (section 5, test 3): the
-- poka-yoke must tell the operator "this Lot belongs to another Area".
--
-- This function reveals exactly one thing across Areas: which Area a Lot No. belongs to.
-- No versions, photos, users or dates. SECURITY DEFINER so it can see past RLS; fixed
-- search_path; callable only by the API role.

CREATE FUNCTION app_lot_area(p_lot_no text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.area_id FROM evidence_record r WHERE r.lot_no = upper(btrim(p_lot_no))
$$;

REVOKE ALL ON FUNCTION app_lot_area(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_lot_area(text) TO bagcheck_api;
