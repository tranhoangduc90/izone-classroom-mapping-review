"""Read ERP under the mapping service identity. Never print names or credentials."""
import json
from pathlib import Path
import subprocess
import sys

def query(sql):
    result = subprocess.run(['docker','exec','-i','mapping-postgres','sh','-c',
        'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d mapping_db'],
        input=sql, text=True, capture_output=True, timeout=30, check=True)
    return result.stdout.strip()

def main(mode):
    if mode not in ('preview','apply'):
        raise ValueError('invalid mode')
    linked = query("""BEGIN READ ONLY;
        SELECT coalesce(json_agg(DISTINCT erp_course_class_id::text),'[]') FROM (
         SELECT erp_course_class_id FROM mapping.classroom_course_mapping
         UNION SELECT erp_course_class_id FROM mapping.student_mapping_review
        ) a WHERE erp_course_class_id IS NOT NULL;
        COMMIT;""")
    command=['systemd-run','-q','--pipe','--wait','--collect',
        '-p','User=izone-mapping-sync','-p','Group=izone-mapping-sync',
        '-p','WorkingDirectory=/opt/izone-mapping-sync/activation',
        '-p','LoadCredential=mapping-sync.json:/etc/izone-mapping-sync/credentials.json',
        '-p','NoNewPrivileges=yes','-p','ProtectSystem=strict','-p','RuntimeMaxSec=160',
        '/opt/izone-mapping-sync/runtime/bin/node',str(Path(__file__).resolve().with_name('read.mjs')),linked]
    data = subprocess.run(command, capture_output=True,text=True,timeout=170,check=True).stdout
    event = json.loads(data)
    counts = [len(room['people']) for room in event['rooms']]
    # Encode only to keep the psql input independent of names and quoting.
    value = data.encode().hex()
    finish = 'ROLLBACK' if mode=='preview' else 'COMMIT'
    result = query(f"""BEGIN;
    SET LOCAL statement_timeout='12s';
    SET LOCAL lock_timeout='2s';
    SELECT practice67_source.publish(convert_from(decode('{value}','hex'),'UTF8')::jsonb);
    SELECT count(distinct class_id),count(student_ref) FROM writing_classroom_access.unpaired_practice;
    {finish};""")
    print(json.dumps(dict(mode=mode, rooms=len(counts), members=sum(counts), result=result)))

if __name__=='__main__':
    try:
        main(sys.argv[1])
    except Exception as error:
        print('ERP practice refresh failed:',type(error).__name__,file=sys.stderr)
        sys.exit(1)
