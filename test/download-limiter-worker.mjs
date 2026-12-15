import {openDownloadLimiter} from '../download-limiter.mjs';
if (process.send) {
const limiter=openDownloadLimiter(process.argv[2],{clock:()=>1_000_000});
process.once('message',msg=>{
  if (msg!=='go') throw new Error('Unrecognized fixture signal');
  const result=limiter.take('192.0.2.10');
  limiter.close();
  process.send(result,()=>process.disconnect());
});
process.send('ready');

}
