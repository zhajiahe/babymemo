// Shared delivery policy and SQL; no Worker or network dependencies.
const contextErrors=new Set(['WECHAT_SEND_REJECTED','WECHAT_CONTEXT_REQUIRED','WECHAT_STALE_TOKEN','WECHAT_PROTOCOL_ERROR','WECHAT_CONTEXT_RESTRICTED']);
const newerContext=(row,member)=>Boolean(member.context_cipher&&member.context_updated_at&&member.context_updated_at>row.updated_at);
export function canAttemptReportDelivery(row,member,at,recoverExpired=false){
 if(row.state==='sent')return false;
 if(row.state==='failed')return recoverExpired&&row.error_code==='REPORT_WINDOW_EXPIRED'&&newerContext(row,member);
 if(row.state==='waiting_context')return newerContext(row,member);
 if(row.state==='pending')return true;
 if(row.state==='retry')return row.attempts<3;
 // Preserve the existing client ID and recover an abandoned sending lease.
 return row.state==='sending'&&Date.parse(row.updated_at)<at-30*60000;
}
export function reportFailureState(reason,attempts){
 if(contextErrors.has(reason))return 'waiting_context';
 if(reason==='REPORT_DISABLED'||reason==='WECHAT_NOT_SUBSCRIBED'||reason==='WECHAT_AUTH_EXPIRED')return 'failed';
 return attempts>=3?'failed':'retry';
}
const latestPredicate="NOT EXISTS (SELECT 1 FROM family_reports newer WHERE newer.kind=r.kind AND newer.period_start>r.period_start)";
export const LATEST_REPORTS_SQL="SELECT r.* FROM family_reports r WHERE "+latestPredicate+" ORDER BY r.period_start DESC LIMIT 2";
export const PENDING_RECIPIENT_REPORTS_SQL="SELECT r.* FROM family_reports r JOIN family_report_deliveries d ON r.kind=d.kind AND r.period_start=d.period_start WHERE d.connection_id=? AND (d.state IN ('pending','retry','waiting_context','sending') OR (d.state='failed' AND d.error_code='REPORT_WINDOW_EXPIRED')) AND "+latestPredicate+" ORDER BY r.period_start DESC LIMIT 2";
export const CLAIM_REPORT_SQL="UPDATE family_report_deliveries SET state='sending',attempts=attempts+1,updated_at=? WHERE kind=? AND period_start=? AND connection_id=? AND state=? AND attempts=? AND updated_at=? AND NOT EXISTS (SELECT 1 FROM family_reports newer WHERE newer.kind=family_report_deliveries.kind AND newer.period_start>family_report_deliveries.period_start)";
export const RETIRE_OLDER_REPORTS_SQL="UPDATE family_report_deliveries SET state='failed',error_code=COALESCE(error_code,'REPORT_SUPERSEDED'),updated_at=? WHERE (state IN ('pending','retry','waiting_context') OR (state='sending' AND updated_at<?)) AND EXISTS (SELECT 1 FROM family_reports newer WHERE newer.kind=family_report_deliveries.kind AND newer.period_start>family_report_deliveries.period_start)";
