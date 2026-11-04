import{upstreamError,sanitizeLogError}from'./request-log.js';
import{StringDecoder}from'node:string_decoder';import{createGunzip,createInflate,createBrotliDecompress}from'node:zlib';
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const plus=(...values)=>values.every(v=>v!==null)&&Number.isSafeInteger(values.reduce((a,b)=>a+b,0))?values.reduce((a,b)=>a+b,0):null;
const nonempty=v=>typeof v==='string'&&v.length>0;
// Passive bounded observer. Numeric usage, timing and bounded error explanations survive; successful message content is never returned or saved.
export class UsageParser{
 constructor(protocol,type='',{maxBytes=4*1024*1024,captureError=false,secrets=[]}={}){this.secrets=secrets;this.captureError=captureError;this.errorMessage=null;this.protocol=protocol;this.sse=String(type).toLowerCase().includes('text/event-stream');this.plainError=captureError&&!this.sse&&!/json/i.test(type);this.supported=this.sse||/json/i.test(type)||this.plainError;this.maxBytes=maxBytes;this.lineOverflow=false;this.decoder=new StringDecoder('utf8');this.buffer='';this.data=[];this.eventName='';this.size=0;this.discard=false;this.values={};this.firstTokenMs=null;this.terminal=false;this.streamError=false;this.note=this.supported?null:'unsupported_content_type';this.ended=false;this.lastMs=0;}
 numeric(name,value){if(value===undefined)return;const n=count(value);if(n===null){this.note='invalid_usage';return;}this.values[name]=n;}
 usage(u){if(!u||typeof u!=='object'||Array.isArray(u))return;
  if(this.protocol==='messages'){
   this.numeric('baseInput',u.input_tokens);this.numeric('output',u.output_tokens);this.numeric('read',u.cache_read_input_tokens);this.numeric('write',u.cache_creation_input_tokens);
  }else{
   const chat=this.protocol==='chat',details=chat?u.prompt_tokens_details:u.input_tokens_details;this.numeric('input',chat?u.prompt_tokens:u.input_tokens);this.numeric('output',chat?u.completion_tokens:u.output_tokens);this.numeric('read',details?.cached_tokens);this.numeric('write',details?.cache_write_tokens);this.numeric('reasoning',(chat?u.completion_tokens_details:u.output_tokens_details)?.reasoning_tokens);this.numeric('reportedTotal',u.total_tokens);
  }
 }
 payload(obj,ms,eventName=''){
  if(!obj||typeof obj!=='object'||Array.isArray(obj))return;
  const type=obj.type||eventName;
  if(obj.error||obj.response?.error||type==='error'||type==='response.failed'||type==='response.incomplete'){this.streamError=true;this.errorMessage=upstreamError(obj)||this.errorMessage;}else if(this.captureError)this.errorMessage=upstreamError(obj)||this.errorMessage;
  if(type==='message_stop'||type==='response.completed'||type==='response.failed'||type==='response.incomplete')this.terminal=true;
  if(this.protocol==='responses'){this.usage(obj.response?.usage||obj.usage);if(this.sse&&['response.output_text.delta','response.reasoning_text.delta','response.reasoning_summary_text.delta','response.function_call_arguments.delta','response.refusal.delta','response.audio.delta','response.output_audio.delta'].includes(type)&&nonempty(obj.delta))this.content(ms);}
  else if(this.protocol==='messages'){
   this.usage(obj.message?.usage);this.usage(obj.usage);
   if(this.sse&&type==='content_block_delta'&&[obj.delta?.text,obj.delta?.thinking,obj.delta?.partial_json].some(nonempty))this.content(ms);
   if(this.sse&&type==='content_block_start'&&nonempty(obj.content_block?.text))this.content(ms);
  }else{
   this.usage(obj.usage);if(this.sse&&obj.choices?.some(c=>nonempty(c.delta?.content)||nonempty(c.delta?.reasoning_content)||nonempty(c.delta?.function_call?.arguments)||c.delta?.tool_calls?.some(t=>nonempty(t.function?.arguments))))this.content(ms);
  }
 }
 content(ms){if(this.firstTokenMs===null&&Number.isFinite(ms)&&ms>=0)this.firstTokenMs=ms;}
 parse(data,ms,name){if(data.trim()==='[DONE]'){this.terminal=true;return;}try{this.payload(JSON.parse(data),ms,name);}catch{this.note='invalid_payload';}}
 line(line,ms){if(line.endsWith('\r'))line=line.slice(0,-1);if(!line){if(!this.discard&&this.data.length)this.parse(this.data.join('\n'),ms,this.eventName);this.data=[];this.size=0;this.eventName='';this.discard=false;return;}if(line.startsWith(':'))return;if(this.discard)return;
  if(line.startsWith('event:'))this.eventName=line.slice(6).trim();
  if(line.startsWith('data:')){const value=line.slice(5).replace(/^ /,'');this.size+=Buffer.byteLength(value);if(this.size>this.maxBytes){this.note='capture_limit';this.discard=true;this.data=[];}else this.data.push(value);}
 }
 push(chunk,ms=0){if(this.ended||!this.supported)return;this.lastMs=ms;const text=this.decoder.write(chunk);
  if(!this.sse){if(this.discard)return;this.size+=chunk.length;if(this.size>this.maxBytes){this.note='capture_limit';this.discard=true;this.buffer='';return;}this.buffer+=text;return;}
  // Long lines are discarded until the next frame boundary; memory never follows response size.
  this.buffer+=text;let index;while((index=this.buffer.indexOf('\n'))!==-1){const line=this.buffer.slice(0,index);this.buffer=this.buffer.slice(index+1);if(this.lineOverflow){this.lineOverflow=false;continue;}this.line(line,ms);}if(Buffer.byteLength(this.buffer)>this.maxBytes){this.note='capture_limit';this.buffer='';this.data=[];this.discard=true;this.lineOverflow=true;}
 }
 end(){if(!this.ended){this.ended=true;this.buffer+=this.decoder.end();if(this.supported){if(this.sse){if(this.buffer)this.line(this.buffer,this.lastMs);if(this.data.length&&!this.discard)this.parse(this.data.join('\n'),this.lastMs,this.eventName);}else if(!this.discard&&this.buffer.trim()){if(this.plainError){try{this.errorMessage=upstreamError(JSON.parse(this.buffer));}catch{this.errorMessage=this.buffer;}}else this.parse(this.buffer,0);}}this.buffer='';this.data=[];}
  const v=this.values,read=v.read??null,write=v.write??null,output=v.output??null;let input=this.protocol==='messages'?plus(v.baseInput??null,read,write):v.input??null;
  let newInput=this.protocol==='messages'?plus(v.baseInput??null,write):(input!==null&&read!==null&&read<=input?input-read:null);
  if(input!==null&&read!==null&&read>input){this.note='invalid_usage';newInput=null;}
  const total=plus(input,output),known=Object.keys(v).length>0;
  return{inputTokens:input,newInputTokens:newInput,outputTokens:output,cacheReadTokens:read,cacheWriteTokens:write,reasoningTokens:v.reasoning??null,totalTokens:total,firstTokenMs:this.firstTokenMs,usageState:input!==null&&output!==null?'complete':known?'partial':'missing',note:this.note,terminal:this.terminal,streamError:this.streamError,errorMessage:sanitizeLogError(this.errorMessage,this.secrets)};
 }
}
export function observeUsage(protocol,headers={},options={}){
 const parser=new UsageParser(protocol,headers['content-type']||'',options),encoding=String(headers['content-encoding']||'identity').toLowerCase();let decoder=null,finished=null,elapsed=0,decodedBytes=0,errored=false,ended=false;
 const factory={gzip:createGunzip,deflate:createInflate,br:createBrotliDecompress}[encoding];
 if(factory){decoder=factory();decoder.on('data',b=>{decodedBytes+=b.length;if(decodedBytes>128*1024*1024){parser.note='capture_limit';errored=true;decoder.destroy();return;}parser.push(b,elapsed);});decoder.on('error',()=>{errored=true;parser.note='decode_failed';});}
 else if(!['identity',''].includes(encoding)){parser.supported=false;parser.note='unsupported_encoding';}
 return{
  isSse:parser.sse,
  push(chunk,ms){if(ended)return;elapsed=ms;try{if(decoder){if(!errored&&!decoder.destroyed){if(decoder.writableLength>8*1024*1024){errored=true;parser.note='capture_limit';decoder.destroy();}else decoder.write(chunk);}}else parser.push(chunk,ms);}catch{errored=true;parser.note='invalid_payload';}},
  finish(){if(finished)return finished;ended=true;finished=(async()=>{if(decoder&&!decoder.destroyed){await new Promise(resolve=>{const timer=setTimeout(()=>{errored=true;parser.note='decode_timeout';decoder.destroy();resolve();},3000);timer.unref?.();const done=()=>{clearTimeout(timer);resolve();};decoder.once('end',done);decoder.once('close',done);decoder.once('error',done);decoder.end();});}return parser.end();})();return finished;}
 };
}
