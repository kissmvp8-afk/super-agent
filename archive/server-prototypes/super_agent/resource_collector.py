"""Import observed public GitHub metadata, no model or approval side effects."""
import hashlib,json,re,sqlite3
from datetime import datetime,timezone

class ResourceCollector:
    def __init__(self,catalog):
        self.catalog=catalog
        catalog.db.execute('''CREATE TABLE IF NOT EXISTS resource_observations (
          digest TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, repository_id TEXT NOT NULL,
          observed_at TEXT NOT NULL, evidence TEXT NOT NULL)''');catalog.db.commit()
    def ingest(self,context,scope,*,metadata,commit,category,summary):
        name=metadata.get('repository_full_name',metadata.get('full_name'))
        rid=str(metadata.get('id',''))
        if not rid.isdigit() or metadata.get('visibility')!='public':raise ValueError('identified public GitHub repository required')
        sha=commit.get('object',{}).get('sha',commit.get('sha'))
        if not isinstance(sha,str) or not re.fullmatch(r'[0-9a-f]{40}',sha):raise ValueError('observed fixed GitHub commit required')
        license_info=metadata.get('license') or {}
        license_id=license_info.get('spdx_id') or 'UNKNOWN'
        # No arbitrary API payload or credentials saved; allowlisted public facts.
        evidence=dict(repository_id=rid,repository=name,revision=sha,license_id=license_id,
                      source='https://api.github.com/repos/'+str(name),visibility='public')
        raw=json.dumps(evidence,sort_keys=True);digest=hashlib.sha256(raw.encode()).hexdigest()
        item=self.catalog.propose(context,scope,repository=name,revision=sha,summary=summary,category=category,
                                  license_id=license_id,analysis_source='GitHub observed metadata; '+digest)
        with self.catalog.db:self.catalog.db.execute('INSERT OR IGNORE INTO resource_observations (digest,candidate_id,repository_id,observed_at,evidence) VALUES (?,?,?,?,?)',
            (digest,item['id'],rid,datetime.now(timezone.utc).isoformat(),raw))
        return item

def backup_catalog(catalog,destination):
    """Consistent SQLite snapshot; exclusive new file, never overwrite backup."""
    import os
    fd=os.open(destination,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
    target=sqlite3.connect(destination)
    try:
        catalog.db.backup(target)
        if target.execute('PRAGMA integrity_check').fetchone()[0]!='ok':raise ValueError('backup integrity failed')
    finally:target.close()
