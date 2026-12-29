import test from 'node:test';import assert from 'node:assert/strict';import {register} from 'node:module';
register('../../tests/source-alias-loader.mjs', import.meta.url);
const {createOpenAiCompatibleProvider}=await import('./openaiCompatibleProvider.ts');const {anthropicProvider}=await import('./anthropic/provider.ts');const {geminiProvider}=await import('./gemini/provider.ts');const {openAiProvider}=await import('./openai/provider.ts');const {openRouterProvider}=await import('./openrouter/provider.ts');const {mistralProvider}=await import('./mistral/provider.ts');const {providerEndpoint}=await import('./endpoints.ts');
const event=x=>`data: ${JSON.stringify(x)}\n\n`;
const cases=[
 {name:'OpenAI-compatible',provider:createOpenAiCompatibleProvider({id:'test',name:'test',endpoint:'http://127.0.0.1:9999/completion',headers:()=>({Authorization:'secret'})}),first:event({choices:[{delta:{tool_calls:[{index:0,id:'c',type:'function',function:{name:'unknown_tool',arguments:'{}'}}]}}]})+'data: [DONE]\n\n',second:event({choices:[{delta:{content:'done'}}]})+'data: [DONE]\n\n'},
 {name:'Anthropic',provider:anthropicProvider,first:event({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'c',name:'unknown_tool',input:{}}})+event({type:'message_stop'}),second:event({type:'content_block_start',index:0,content_block:{type:'text',text:'done'}})+event({type:'message_stop'})},
 {name:'Gemini',provider:geminiProvider,first:event({candidates:[{content:{parts:[{functionCall:{id:'c',name:'unknown_tool',args:{}}}]}}]}),second:event({candidates:[{content:{parts:[{text:'done'}]}}]})}
];
for(const c of cases)test(`${c.name} reviews initial and tool follow-up bytes independently`,async()=>{const old=globalThis.fetch,actual=[],reviewed=[];globalThis.fetch=async(endpoint,init)=>{actual.push({endpoint,body:init.body,redirect:init.redirect});return new Response(actual.length===1?c.first:c.second,{status:200})};try{const result=await c.provider.run({apiKey:'secret',model:'model',systemPrompt:'fixed',messages:[{id:'m',role:'user',content:'meal',createdAt:'2026-01-01T00:00:00Z'}],tools:{addPantry(){},updatePantry(){return false},removePantry(){return false},setPantryPreference(){return false},saveRecipe(){throw Error('unexpected')}},reviewRequest:async(request,send)=>{reviewed.push(request);return send()}});assert.equal(result.text,'done');assert.equal(reviewed.length,2);assert.deepEqual(reviewed.map(x=>x.body),actual.map(x=>x.body));assert.deepEqual(reviewed.map(x=>x.endpoint),actual.map(x=>x.endpoint));assert.notEqual(reviewed[0].body,reviewed[1].body);assert.ok(actual.every(x=>x.redirect==='manual'));assert.ok(reviewed.every(x=>!JSON.stringify(x).includes('secret')))}finally{globalThis.fetch=old}});

for(const c of cases)test(`${c.name} does not retry a declined review`,async()=>{let attempts=0;await assert.rejects(()=>c.provider.run({apiKey:'secret',model:'model',systemPrompt:'fixed',messages:[],reviewRequest:async()=>{attempts++;throw Error('DECLINED')}}));assert.equal(attempts,1)});

test('providerEndpoint matches the exact dispatch URL for every cloud provider including Mistral',async()=>{
 const providers=[
  {id:'openai',provider:openAiProvider,body:event({choices:[{delta:{content:'ok'}}]})+'data: [DONE]\n\n'},
  {id:'openrouter',provider:openRouterProvider,body:event({choices:[{delta:{content:'ok'}}]})+'data: [DONE]\n\n'},
  {id:'mistral',provider:mistralProvider,body:event({choices:[{delta:{content:'ok'}}]})+'data: [DONE]\n\n'},
  {id:'anthropic',provider:anthropicProvider,body:event({type:'content_block_start',index:0,content_block:{type:'text',text:'ok'}})+event({type:'message_stop'})},
  {id:'gemini',provider:geminiProvider,body:event({candidates:[{content:{parts:[{text:'ok'}]}}]})}
 ];
 for(const entry of providers){
  const seen=[];
  const result=await entry.provider.run({
   apiKey:'secret',model:'test-model',systemPrompt:'fixed',
   messages:[{id:'m',role:'user',content:'meal',createdAt:'2026-01-01T00:00:00Z'}],
   reviewRequest:async(request)=>{seen.push(request.endpoint);return new Response(entry.body,{status:200});}
  });
  assert.equal(result.text,'ok');
  assert.deepEqual(seen,[providerEndpoint(entry.id,'test-model')]);
 }
 assert.equal(providerEndpoint('mistral','test-model'),'https://api.mistral.ai/v1/chat/completions');
});
