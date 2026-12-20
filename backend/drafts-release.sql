BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE IF NOT EXISTS speaking_independent.chat_draft (
 scope text NOT NULL, student uuid NOT NULL, slot text NOT NULL,
 version integer NOT NULL DEFAULT 1, links text[] NOT NULL CHECK(cardinality(links)<=3),
 saved integer NOT NULL CHECK(saved BETWEEN 0 AND 2 AND saved<=cardinality(links)),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scope,student,slot)
);

CREATE TABLE IF NOT EXISTS speaking_homework.chat_draft (
 scope text NOT NULL, student uuid NOT NULL, slot text NOT NULL,
 version integer NOT NULL DEFAULT 1, links text[] NOT NULL CHECK(cardinality(links)<=3),
 saved integer NOT NULL CHECK(saved BETWEEN 0 AND 2 AND saved<=cardinality(links)),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scope,student,slot)
);

GRANT SELECT,INSERT,UPDATE ON speaking_independent.chat_draft TO speaking_independent_runtime;
GRANT SELECT,INSERT,UPDATE ON speaking_homework.chat_draft TO speaking_homework_login;
COMMIT;
