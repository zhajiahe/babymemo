type Delivery={state:string;attempts:number;updated_at:string;error_code:string|null};
type Recipient={context_cipher:string|null;context_updated_at:string|null};
export function canAttemptReportDelivery(row:Delivery,member:Recipient,at:number,recoverExpired?:boolean):boolean;
export function reportFailureState(reason:string,attempts:number):'waiting_context'|'failed'|'retry';
export const LATEST_REPORTS_SQL:string;
export const PENDING_RECIPIENT_REPORTS_SQL:string;
export const CLAIM_REPORT_SQL:string;
export const RETIRE_OLDER_REPORTS_SQL:string;
