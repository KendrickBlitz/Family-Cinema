import dm from '@alicloud/dm20151123';
import core from '@alicloud/openapi-core';
import dara from '@darabonba/typescript';
import {address,check,DeliveryError,type MailDelivery} from './accountMail.js';

type Sender=Pick<InstanceType<typeof dm.default>,'singleSendMailWithOptions'>;
type Outcome='accepted'|'limited'|'timeout'|'rejected'|'network'|'unavailable'|'unknown';

// No default cloud credentials, arbitrary endpoints, retries or SDK errors in logs.
export function directMail(env:NodeJS.ProcessEnv, mock?:Sender,
  report:(outcome:Outcome)=>void=outcome=>console.info('account.mail',outcome)):MailDelivery|undefined {
  if(!env.LAB_MAIL_PROVIDER)return;
  check(env.LAB_MAIL_PROVIDER==='directmail','Unknown LAB_MAIL_PROVIDER');
  const from=address(env.LAB_DM_FROM);
  // Never expand a pilot to arbitrary recipients because an environment variable was omitted.
  const stage=env.LAB_DM_STAGE;
  check(stage!=='live'||mock===undefined,'Live delivery requires the cloud client');
  const recipients=new Set(env.LAB_DM_PILOT_TO?.split(',').map(address));
  check(stage==='pilot'&&recipients.size>0&&recipients.size<=10||stage==='live'&&!recipients.size,
    'Choose pilot with 1–10 recipients or live without a pilot list');
  const {LAB_DM_ACCESS_ID:accessKeyId,LAB_DM_ACCESS_SECRET:accessKeySecret,LAB_MAIL_KEY:secret}=env;
  check(accessKeyId?.trim()&&accessKeySecret?.trim()&&secret&&/^[0-9a-f]{64}$/i.test(secret)
    &&secret!==accessKeySecret,'Missing DirectMail settings');
  const client=mock??new dm.default(new core.$OpenApiUtil.Config({
    accessKeyId,accessKeySecret,regionId:'cn-hangzhou',endpoint:'dm.aliyuncs.com',protocol:'https',
  }));
  const accepts=(to:string)=>stage==='live'||recipients.has(address(to));
  return {key:Buffer.from(secret,'hex'),accepts,
    budgetWarning:(pct)=>console.warn('account.mail.budget',pct),async send({to,subject,text}){
    check(accepts(to),'邮件内测暂未开放该地址',403);
    const request=new dm.SingleSendMailRequest({
      accountName:from,addressType:1,replyToAddress:false,toAddress:address(to),subject,textBody:text,
    });
    // Stay below the desktop's 12 s request timeout. An ambiguous result must not trigger a duplicate.
    const runtime=new dara.RuntimeOptions({autoretry:false,maxAttempts:1,connectTimeout:2500,readTimeout:8000});
    let outcome:Outcome='unknown';
    try{
      const res=await client.singleSendMailWithOptions(request,runtime);
      if(res.statusCode===200&&res.body?.requestId)outcome='accepted';
      else if(res.statusCode===429)outcome='limited';
      else if((res.statusCode??0)>=500)outcome='unavailable';
      else if((res.statusCode??0)>=400)outcome='rejected';
    }catch(e){
      const err=e as {name?:unknown;code?:unknown;statusCode?:number}|null;
      const code=String(err?.code??'');
      // httpx can set only the name, without an error code. Never expose the raw SDK exception.
      if(err?.name==='RequestTimeoutError'||/timeout|timedout/i.test(code))outcome='timeout';
      else if(err?.statusCode===429||/throttl/i.test(code))outcome='limited';
      else if(err?.statusCode && err.statusCode>=500)outcome='unavailable';
      else if(err?.statusCode && err.statusCode>=400)outcome='rejected';
      else if(/^(ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE)$/.test(code))outcome='network';
    }
    report(outcome);
    if(outcome!=='accepted')throw new DeliveryError(outcome);
  }};
}
