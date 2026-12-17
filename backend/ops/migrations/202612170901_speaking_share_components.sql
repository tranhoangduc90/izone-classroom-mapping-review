-- Serialize claim installation with receipt writes, leave historical receipts intact.
SET LOCAL lock_timeout='3s';
LOCK TABLE speaking_homework.conversation_claim, speaking_independent.claim IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE speaking_independent.share_component (
  namespace text NOT NULL, scope text NOT NULL, component text NOT NULL,
  owner_id uuid NOT NULL, PRIMARY KEY(namespace,scope,component)
);
CREATE INDEX share_component_owner ON speaking_independent.share_component(namespace,owner_id);
INSERT INTO speaking_independent.share_component
 SELECT 'course',course_id,k,id FROM speaking_homework.conversation_claim
 CROSS JOIN LATERAL unnest(ARRAY['s:'||share_id,'f:'||fingerprint]) k
 UNION ALL
 SELECT 'local',scope_key,k,link_id FROM speaking_independent.claim
 CROSS JOIN LATERAL unnest(ARRAY['s:'||share_id,'f:'||fingerprint]) k;

CREATE FUNCTION speaking_independent.index_share_components() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ns text; owner_key uuid; bucket text; proof jsonb; link_key uuid;
BEGIN
  IF TG_TABLE_NAME='claim' THEN
    ns:='local';
    IF TG_OP<>'INSERT' THEN owner_key:=OLD.link_id; END IF;
  ELSE
    ns:='course';
    IF TG_OP<>'INSERT' THEN owner_key:=OLD.id; END IF;
  END IF;
  IF TG_OP<>'INSERT' THEN
    DELETE FROM speaking_independent.share_component WHERE namespace=ns AND owner_id=owner_key;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  END IF;
  IF ns='local' THEN
    owner_key:=NEW.link_id; bucket:=NEW.scope_key; link_key:=owner_key;
  ELSE
    owner_key:=NEW.id; bucket:=NEW.course_id; link_key:=NEW.source_id;
  END IF;
  IF position(',' in NEW.share_id)>0 THEN
    IF ns='local' THEN
      SELECT evidence INTO proof FROM speaking_independent.link WHERE id=link_key;
    ELSIF NEW.source_kind LIKE 'independent_%' THEN
      SELECT evidence INTO proof FROM speaking_independent.link WHERE id=link_key;
    ELSIF NEW.source_kind='practice' THEN
      SELECT evidence INTO proof FROM speaking_homework.practice_link WHERE id=link_key;
    ELSE
      SELECT evidence INTO proof FROM speaking_homework.submission_link WHERE id=link_key;
    END IF;
  END IF;
  INSERT INTO speaking_independent.share_component(namespace,scope,component,owner_id)
    SELECT ns,bucket,k,owner_key FROM (
      SELECT 's:'||unnest(string_to_array(NEW.share_id,',')) AS k
      UNION SELECT 'f:'||NEW.fingerprint
      UNION SELECT 'f:'||(v->>'fingerprint') FROM jsonb_array_elements(proof->'continuation') v
    ) components ORDER BY k;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION speaking_independent.index_share_components() FROM PUBLIC;
CREATE TRIGGER speaking_claim_components AFTER INSERT OR UPDATE OR DELETE ON speaking_independent.claim
FOR EACH ROW EXECUTE FUNCTION speaking_independent.index_share_components();
CREATE TRIGGER speaking_claim_components AFTER INSERT OR UPDATE OR DELETE ON speaking_homework.conversation_claim
FOR EACH ROW EXECUTE FUNCTION speaking_independent.index_share_components();
