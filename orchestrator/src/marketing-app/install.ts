import {bootstrapMarketing,MarketingOwnerSetupError} from './bootstrap.js';

bootstrapMarketing(process.env).catch((error:unknown)=>{
  // The provisioning driver can include credentials or account fields in details.
  const code=(error as {code?:unknown})?.code;
  const detail=error instanceof MarketingOwnerSetupError?error.message:
    typeof code==='string'&&/^[A-Z0-9]{5}$|^ERR_[A-Z0-9_]{1,60}$/u.test(code)?code:'configuration or schema check';
  console.error('RL72 Marketing provisioning failed:',detail);
  process.exitCode=1;
});
