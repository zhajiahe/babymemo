import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {canAttemptReportDelivery,reportFailureState,LATEST_REPORTS_SQL,PENDING_RECIPIENT_REPORTS_SQL,CLAIM_REPORT_SQL,RETIRE_OLDER_REPORTS_SQL} from '../src/family-report-delivery.mjs';
import {scheduledReportPeriods,reportPeriod} from '../src/family-report-schedule.mjs';

test('weekly report is the current local Monday-Sunday, monthly report is last complete month',()=>{
 assert.deepEqual(reportPeriod('week','2026-10-18'),{kind:'week',start:'2026-10-12',end:'2026-10-18'});
 assert.deepEqual(reportPeriod('month','2026-11-01'),{kind:'month',start:'2026-10-01',end:'2026-10-31'});
 assert.deepEqual(reportPeriod('month','2026-03-01'),{kind:'month',start:'2026-02-01',end:'2026-02-28'});
});
test('reports run on recipient configured local calendar, not UTC',()=>{
 const sunday=new Date('2026-10-18T12:05:00Z');
 assert.deepEqual(scheduledReportPeriods(sunday,'Asia/Shanghai',20),[{kind:'week',start:'2026-10-12',end:'2026-10-18'}]);
 assert.deepEqual(scheduledReportPeriods(sunday,'America/Los_Angeles',20),[]);
 assert.deepEqual(scheduledReportPeriods(new Date('2026-11-01T12:03:00Z'),'Asia/Shanghai',20),[
  {kind:'week',start:'2026-10-26',end:'2026-11-01'},
  {kind:'month',start:'2026-10-01',end:'2026-10-31'}
 ]);
});
test('daylight saving spring-forward does not affect date range',()=>{
 assert.deepEqual(scheduledReportPeriods(new Date('2026-03-08T18:00:00Z'),'America/Los_Angeles',12),[]);
 assert.deepEqual(scheduledReportPeriods(new Date('2026-03-08T20:00:00Z'),'America/Los_Angeles',12),[
  {kind:'week',start:'2026-03-02',end:'2026-03-08'}
 ]);
});

test('inbound and hourly paths use the same delivery policy',()=>{
 const reports=readFileSync(new URL('../src/family-reports.ts',import.meta.url),'utf8');
 const wechat=readFileSync(new URL('../src/wechat.ts',import.meta.url),'utf8');
 assert.match(wechat,/retryPendingFamilyReportsForConnection\(this\.env,connectionId\)/);
 assert.match(reports,/prepare\(PENDING_RECIPIENT_REPORTS_SQL\)/);
 assert.match(reports,/await deliver\(env,report,connectionId,false,true\)/);
 assert.match(reports,/prepare\(LATEST_REPORTS_SQL\)/);
 assert.match(reports,/prepare\(CLAIM_REPORT_SQL\)/);
 assert.doesNotMatch(reports,/36\*3600000/);
});

const failedAt='2026-12-08T01:00:14.000Z';
const nextContext='2026-12-08T15:00:22.000Z';
const checkAt=Date.parse('2026-12-11T10:00:00Z');
const fresh={context_cipher:'encrypted',context_updated_at:nextContext};
const stale={...fresh,context_updated_at:'2026-12-01T11:11:25.000Z'};
const row=(state,error_code=null,attempts=1)=>({state,error_code,attempts,updated_at:failedAt});
test('production regression: expired weekly report survives until the next incoming context',()=>{
 const expired=row('failed','REPORT_WINDOW_EXPIRED');
 assert.equal(canAttemptReportDelivery(expired,stale,checkAt,true),false);
 assert.equal(canAttemptReportDelivery(expired,fresh,checkAt,false),false);
 assert.equal(canAttemptReportDelivery(expired,fresh,checkAt,true),true);
 assert.equal(canAttemptReportDelivery(row('sent'),fresh,checkAt,true),false);
 assert.equal(canAttemptReportDelivery(row('failed','REPORT_DISABLED'),fresh,checkAt,true),false);
});
test('context rejection waits for a fresh context even after three previous attempts',()=>{
 assert.equal(reportFailureState('WECHAT_CONTEXT_RESTRICTED',4),'waiting_context');
 assert.equal(reportFailureState('WECHAT_SEND_REJECTED',3),'waiting_context');
 assert.equal(canAttemptReportDelivery(row('waiting_context','WECHAT_SEND_REJECTED',4),stale,checkAt),false);
 assert.equal(canAttemptReportDelivery(row('waiting_context','WECHAT_SEND_REJECTED',4),fresh,checkAt),true);
 assert.equal(canAttemptReportDelivery(row('waiting_context','WECHAT_CONTEXT_REQUIRED'),{context_cipher:null,context_updated_at:null},checkAt),false);
 assert.equal(reportFailureState('WECHAT_AUTH_EXPIRED',1),'failed');
 assert.equal(reportFailureState('REPORT_FAILED',2),'retry');
 assert.equal(reportFailureState('REPORT_FAILED',3),'failed');
 assert.equal(canAttemptReportDelivery(row('retry',null,3),fresh,checkAt),false);
 assert.equal(canAttemptReportDelivery(row('sending'),fresh,Date.parse(failedAt)+29*60000),false);
 assert.equal(canAttemptReportDelivery(row('sending'),fresh,Date.parse(failedAt)+31*60000),true);
});
test('SQLite delivery queue selects at most the newest week and month per recipient and claims once',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec("CREATE TABLE family_reports(kind TEXT,period_start TEXT,PRIMARY KEY(kind,period_start)); CREATE TABLE family_report_deliveries(kind TEXT,period_start TEXT,connection_id TEXT,client_id TEXT,state TEXT,attempts INTEGER,error_code TEXT,updated_at TEXT,PRIMARY KEY(kind,period_start,connection_id))");
  const report=db.prepare('INSERT INTO family_reports VALUES(?,?)');
  const delivery=db.prepare('INSERT INTO family_report_deliveries VALUES(?,?,?,?,?,?,?,?)');
  for(const [kind,period] of [['week','2026-11-23'],['week','2026-11-30'],['month','2026-10-01'],['month','2026-11-01']]){
   report.run(kind,period);
   delivery.run(kind,period,'a',kind+period,kind==='month'&&period==='2026-11-01'?'sent':period==='2026-11-30'?'failed':'waiting_context',1,period==='2026-11-30'?'REPORT_WINDOW_EXPIRED':'WECHAT_SEND_REJECTED',failedAt);
   delivery.run(kind,period,'b',kind+period+'b','waiting_context',1,'WECHAT_CONTEXT_REQUIRED',failedAt);
  }
  const periods=rows=>rows.map(r=>r.period_start);
  assert.deepEqual(periods(db.prepare(LATEST_REPORTS_SQL).all()),['2026-11-30','2026-11-01']);
  assert.deepEqual(periods(db.prepare(PENDING_RECIPIENT_REPORTS_SQL).all('a')),['2026-11-30']);
  assert.deepEqual(periods(db.prepare(PENDING_RECIPIENT_REPORTS_SQL).all('b')),['2026-11-30','2026-11-01']);
  const claim=db.prepare(CLAIM_REPORT_SQL);
  assert.equal(Number(claim.run(nextContext,'week','2026-11-23','a','waiting_context',1,failedAt).changes),0);
  const args=[nextContext,'week','2026-11-30','a','failed',1,failedAt];
  assert.equal(Number(claim.run(...args).changes),1);
  assert.equal(Number(claim.run(...args).changes),0);
  const claimed=db.prepare("SELECT * FROM family_report_deliveries WHERE connection_id='a' AND period_start='2026-11-30'").get();
  assert.equal(claimed.client_id,'week2026-11-30');
  assert.equal(claimed.attempts,2);
  assert.equal(claimed.error_code,'REPORT_WINDOW_EXPIRED');
  db.prepare(RETIRE_OLDER_REPORTS_SQL).run(nextContext,failedAt);
  const older=db.prepare("SELECT * FROM family_report_deliveries WHERE connection_id='a' AND period_start='2026-11-23'").get();
  assert.equal(older.state,'failed');
  assert.equal(older.error_code,'WECHAT_SEND_REJECTED');
  assert.equal(db.prepare("SELECT state FROM family_report_deliveries WHERE connection_id='a' AND period_start='2026-11-01'").get().state,'sent');
 }finally{db.close()}
});
