-- In the Monday review the leader marks promises done during the call, so they can now change their own team's promises too.
-- A buyer's promise (no owner on our side) still changes only by the buyer, whoever wrote it down, or the deal's owner.
ALTER POLICY own_update ON promises USING (tenant_id = app_tenant_id() AND (
  owner_id = app_user_id() OR created_by = app_user_id() OR deal_id IN (SELECT id FROM deals WHERE owner_id = app_user_id()) OR owner_id IN (SELECT app_visible_user_ids())));
