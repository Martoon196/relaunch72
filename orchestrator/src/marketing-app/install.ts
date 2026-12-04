import {bootstrapMarketing} from './bootstrap.js';

bootstrapMarketing(process.env).catch((error:unknown)=>{
  // The provisioning driver can include credentials or account fields in details.
  const code=(error as {code?:unknown})?.code;
  console.error('RL72 Marketing provisioning failed',typeof code==='string'&&/^[A-Z0-9]{5}$/u.test(code)?code:'configuration or schema check');
  process.exitCode=1;
});
