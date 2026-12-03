import * as vika from './vika.mjs';
import {schema} from './schema.mjs';
import {InputError, canonical} from './domain.mjs';

// SQLite is an in-memory query index. Vika holds both business data and the
// private write-ahead journal. Only one application instance may write it.
const tables = ['records','events','match_pairs','rights_users','sync_jobs','delete_jobs','audit'];
export function cloudStore(db) {
  let controls = [], manifest = null, baseline = '', uncertain = false;
  const capture = () => Object.fromEntries(tables.map(t => [t,db.prepare(`SELECT * FROM ${t}`).all()]));
  const encode = state => JSON.stringify(state);
  function replace(state) {
    db.exec('BEGIN');
    try {
      for (const t of [...tables].reverse()) db.exec(`DELETE FROM ${t}`);
      for (const t of tables) for (const row of state[t] || []) {
        const keys = Object.keys(row);
        db.prepare(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => row[k]));
      }
      db.exec('COMMIT');
    } catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  async function readControls() {
    // Vika may return its automatically created blank rows with no key.
    // Only keyed records belong to the journal; leave blank rows untouched.
    controls = (await vika.readAll('system')).filter(r =>
      typeof r.fields?.键 === 'string' && r.fields.键 !== '');
    const rows = controls.filter(r => r.fields.键 === 'manifest');
    if (rows.length > 1) throw new InputError('系统状态存在重复键，需管理员复核。',503);
    manifest = rows[0] ? JSON.parse(rows[0].fields.内容) : null;
  }
  async function put(key, value) {
    const rows = controls.filter(r => r.fields.键 === key);
    if (rows.length > 1) throw new InputError('系统状态存在重复键。',503);
    const fields = {键:key,内容:JSON.stringify(value)};
    const data = await vika.request('system',rows.length ? 'PATCH':'POST',{
      fieldKey:'name',records:[{fields,...(rows.length ? {recordId:rows[0].recordId} : {})}]
    });
    if (!data.records?.[0]?.recordId) throw new InputError('系统状态写入未确认。',503);
    if (rows.length) rows[0].fields = fields;
    else controls.push({recordId:data.records[0].recordId,fields});
  }
  function journal() {
    if (!manifest) return null;
    let text = '';
    for (let i = 0; i < manifest.chunks; i++) {
      const rows = controls.filter(r => r.fields.键 === `${manifest.slot}:${i}`);
      if (rows.length !== 1) throw new InputError('系统状态不完整，停止写入。',503);
      text += JSON.parse(rows[0].fields.内容);
    }
    return JSON.parse(text);
  }
  async function writeJournal(state) {
    const text = encode(state), slot = manifest?.slot === 'A' ? 'B':'A';
    const chunks = Math.max(1,Math.ceil(text.length/20000));
    if (chunks > 100) throw new InputError('系统状态超出当前部署容量，请管理员升级存储配置。',503);
    for (let i = 0; i < chunks; i++) await put(`${slot}:${i}`,text.slice(i*20000,(i+1)*20000));
    // Clear unused tails as well: a shorter snapshot must not retain originals
    // from a permanently deleted listing in either journal slot.
    for (const row of controls.filter(r => r.fields.键.startsWith(`${slot}:`) && Number(r.fields.键.slice(2)) >= chunks)) {
      await put(row.fields.键,'');
    }
    const next = {slot,chunks,pending:true};
    await put('manifest',next);
    manifest = next;
  }
  async function pushPending() {
    for (const job of db.prepare('SELECT * FROM delete_jobs').all()) {
      await vika.remove(job.kind,job.record_id,job.remote_id);
      db.prepare('DELETE FROM delete_jobs WHERE record_id=?').run(job.record_id);
    }
    for (const job of db.prepare('SELECT * FROM sync_jobs').all()) {
      const row = db.prepare('SELECT * FROM records WHERE id=?').get(job.record_id);
      if (!row || row.demo) continue;
      let remoteId = row.remote_id;
      if (!remoteId) {
        const found = (await vika.readAll(row.kind)).filter(r => r.fields[schema[row.kind].id] === row.id);
        if (found.length > 1) throw new InputError('维格表业务ID重复，请管理员处理。',409);
        remoteId = found[0]?.recordId;
      }
      remoteId = await vika.upsert(row.kind,JSON.parse(row.fields),remoteId);
      db.prepare('UPDATE records SET remote_id=? WHERE id=?').run(remoteId,row.id);
      db.prepare('DELETE FROM sync_jobs WHERE record_id=?').run(row.id);
    }
  }
  async function commit() {
    const state = capture();
    if (!uncertain && encode(state) === baseline) return;
    uncertain = true;
    // This pointer is the durable commit point. Recovery completes any writes
    // interrupted by a restart, preserving owner tokens and notification IDs.
    await writeJournal(state);
    await pushPending();
    // Keep the snapshot as recovery metadata; on a clean startup, the four
    // business tables override its fields. No disk is needed on Render.
    const complete = capture();
    await writeJournal(complete);
    await put('manifest',{...manifest,pending:false});
    manifest.pending = false;
    baseline = encode(complete);
    uncertain = false;
  }
  async function refresh(onStatus) {
    for (const kind of Object.keys(schema)) {
      const rows = await vika.readAll(kind);
      const remoteIds = new Set(rows.map(r => r.recordId));
      // A removed Vika row must not remain visible from the previous snapshot.
      for (const old of db.prepare('SELECT id,remote_id FROM records WHERE kind=?').all(kind)) {
        if (!old.remote_id || remoteIds.has(old.remote_id) || db.prepare('SELECT 1 FROM sync_jobs WHERE record_id=?').get(old.id)) continue;
        db.prepare('DELETE FROM match_pairs WHERE listing_id=? OR demand_id=?').run(old.id,old.id);
        db.prepare('DELETE FROM rights_users WHERE right_id=? OR demand_id=?').run(old.id,old.id);
        db.prepare('DELETE FROM records WHERE id=?').run(old.id);
      }
      for (const row of rows) {
        const f = vika.fromVika(kind,row.fields), rid = f[schema[kind].id];
        if (!rid) continue; // Collector drafts are validated by vikaPull.
        const old = db.prepare('SELECT * FROM records WHERE id=? AND kind=?').get(rid,kind);
        if (db.prepare('SELECT 1 FROM sync_jobs WHERE record_id=?').get(rid)) continue;
        if (kind === 'listings' && old && onStatus) {
          const previous = JSON.parse(old.fields).房源状态;
          if (previous !== f.房源状态) {
            // Update other fields first so status validation sees current data.
            db.prepare('UPDATE records SET fields=? WHERE id=?').run(JSON.stringify({...f,房源状态:previous}),rid);
            onStatus(rid,f.房源状态);
            continue;
          }
        }
        const text = JSON.stringify(f);
        if (old) {
          db.prepare('UPDATE records SET fields=?,remote_id=?,version=version+? WHERE id=?')
            .run(text,row.recordId,Number(text !== old.fields),rid);
        } else {
          db.prepare('INSERT INTO records(id,kind,fields,canonical,remote_id) VALUES(?,?,?,?,?)')
            .run(rid,kind,text,kind === 'listings' ? canonical(f.来源链接) : null,row.recordId);
        }
      }
    }
  }
  return {
    async init() {
      for (const kind of [...Object.keys(schema),'system']) if (!vika.configured(kind))
        throw new InputError(`云端部署缺少维格表配置：${kind}`,503);
      await readControls();
      const saved = journal();
      if (saved) replace(saved);
      if (manifest?.pending) {
        uncertain = true;
        await pushPending();
        await commit();
      }
      await refresh();
      baseline = encode(capture());
    },
    refresh, commit,
    async recover() {
      await readControls();
      const saved = journal();
      if (saved) replace(saved);
      else replace(Object.fromEntries(tables.map(t => [t,[]])));
      if (manifest?.pending) { uncertain = true; await pushPending(); await commit(); }
      await refresh();
      baseline = encode(capture());
      uncertain = false;
    }
  };
}
