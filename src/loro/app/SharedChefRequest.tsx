import {useContext,useEffect,useMemo,useRef,useState} from 'react';
import {View} from 'react-native';
import {Pressable,Text} from '@/theme/primitives';
import {StyleSheet} from '@/theme/StyleSheet';
import {LoroWorkspaceValue} from './WorkspaceStatus';
import {disclosureGateway} from '../disclosure/gateway.mjs';
import {createReviewedProviderSession,sharedChefSystemPrompt} from '../disclosure/provider-session.mjs';
import {parseToolArguments,recipeFromToolArgs} from '@/chef/toolPayload';
import {providerEndpoint} from '@/llm/endpoints';
import {providerForId} from '@/llm/providers';
import {modelCapabilities,providerMetadata} from '@/llm/registry';
import {getProviderKey} from '@/storage/credentialVault';
import type {ChefToolProposal,PantryItem,ProviderId,Recipe} from '@/domain/types';

function friendlyError(error:unknown):string {
 const message=error instanceof Error?error.message:String(error||'Could not complete the request');
 if(message==='PROHIBITED')return 'This provider endpoint is not permitted in your household processing policy yet. Permit it under Settings → Household and advanced tools → Household processing policy.';
 if(message==='HISTORICAL_POLICY_PROHIBITED')return 'An earlier household processing policy on one or more selected pantry items did not permit this endpoint. Earlier restrictions stay in effect, so changing Settings now cannot authorize those items.';
 if(message==='BLOCKED_POLICY')return 'Blocked by your household processing policy (earlier restrictions on selected pantry items stay in effect).';
 if(message==='HOUSEHOLD_SELECTION_CHANGED')return 'Another tab switched households. Reload this tab before preparing or sending a shared request.';
 if(message==='SOURCE_PROVENANCE_REQUIRED'||message==='INCOMPLETE_PROVENANCE'||message==='SOURCE_MAPPING_UNVERIFIED')return 'Selected pantry items do not have complete disclosure provenance for external sharing.';
 if(message==='REVIEW_DECLINED')return 'Request declined. Nothing was sent.';
 if(message==='REVIEW_DRIFT')return 'Pantry data or household policy changed during review. Prepare the request again to review the updated bytes.';
 return message;
}

export function SharedChefRequest({items,providerId,model,validateRecipe,onComplete}:{items:PantryItem[];providerId:ProviderId;model:string;validateRecipe?:(recipe:Omit<Recipe,'id'|'createdAt'|'updatedAt'>)=>void;onComplete:(text:string,proposals:ChefToolProposal[])=>void}) {
 const workspace=useContext(LoroWorkspaceValue),[selected,setSelected]=useState<string[]>([]),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[draft,setDraft]=useState<any>(null),[status,setStatus]=useState(''),[error,setError]=useState(''),resolveReview=useRef<((v:boolean)=>void)|null>(null),controller=useRef<AbortController|null>(null);
 const endpoint=providerEndpoint(providerId,model);
 const withCurrent=useMemo(()=>(fn:()=>Promise<any>)=>workspace.householdPairing?.selection?.withCurrent
  ? workspace.householdPairing.selection.withCurrent(workspace.householdPairing.selectedHousehold?workspace.household.scope.scopeId:null,fn)
  : fn(),[workspace]);
 const gateway=useMemo(()=>disclosureGateway({runtime:workspace.household,service:workspace.disclosure,provider:workspace.disclosureProvider,randomId:()=>crypto.randomUUID(),withCurrent}),[workspace,withCurrent]);
 useEffect(()=>()=>{resolveReview.current?.(false);controller.current?.abort()},[]);
 useEffect(()=>{const liveIds=new Set(items.map(item=>item.id));setSelected(old=>old.filter(id=>liveIds.has(id)))},[items]);
 const choose=(yes:boolean)=>{const resolve=resolveReview.current;resolveReview.current=null;setDraft(null);resolve?.(yes)};
 const run=async()=>{
  if(!endpoint||!selected.length||busy||workspace.readOnly)return;
  setBusy(true);setError('');setStatus('');
  const abort=new AbortController();controller.current=abort;
  try{
   const selection={itemIds:[...selected].sort(),recipient:endpoint,endpoint,model,purpose:'cooking'},base=await gateway.prepare(selection),prompt=JSON.parse(base.body).messages[0].content,key=await getProviderKey(providerId);
   if(providerMetadata(providerId).credentialRequired&&!key)throw Error('Connect this provider in Settings before sending.');
   const proposals:ChefToolProposal[]=[];
   const reviewRequest=createReviewedProviderSession({gateway,runtime:workspace.household,service:workspace.disclosure,provider:workspace.disclosureProvider,selection,providerId,randomId:()=>crypto.randomUUID(),withCurrent,confirm:(value:any)=>new Promise<boolean>(resolve=>{resolveReview.current=resolve;setDraft(value)}),onOutcome:(outcome:any)=>setStatus(outcome.state==='unknown'?'Delivery is unknown. The request was not automatically retried.':outcome.state==='sent'?`Recipient returned HTTP ${outcome.status}.`:`Request failed with HTTP ${outcome.status}.`)});
   // Never pass private allergy validation into provider-facing tools so rejected tool results cannot leak allergy settings back to the cloud.
   const capabilities=modelCapabilities(providerId,model),result=await providerForId(providerId).run({apiKey:key??'',model,systemPrompt:sharedChefSystemPrompt,messages:[{id:crypto.randomUUID(),role:'user',content:prompt,createdAt:new Date().toISOString()}],signal:abort.signal,reviewRequest,tools:capabilities.toolCalling===false?undefined:{forceProposals:true,propose:p=>proposals.push(p),addPantry:()=>{},updatePantry:()=>false,removePantry:()=>false,setPantryPreference:()=>false,saveRecipe:()=>{throw Error('PROPOSAL_REQUIRED')}}});
   const safeProposals:ChefToolProposal[]=[];
   let blockedByAllergy=0;
   for(const proposal of proposals){
    if(proposal.toolName==='recipe_save'&&validateRecipe){
     try{
      validateRecipe(recipeFromToolArgs(parseToolArguments(proposal.arguments)));
     }catch{
      blockedByAllergy+=1;
      continue;
     }
    }
    safeProposals.push(proposal);
   }
   if(blockedByAllergy>0){
    setStatus(prior=>`${prior?`${prior} `:''}${blockedByAllergy} suggested recipe${blockedByAllergy===1?' was':'s were'} hidden locally by your allergy settings.`);
   }
   onComplete(result.text,safeProposals);
  }catch(e){
   setError(friendlyError(e));
  }finally{
   controller.current=null;setBusy(false);
  }
 };
 if(!endpoint)return null;
 if(workspace.readOnly)return <Text style={styles.copy}>External shared requests are unavailable in a read-only workspace.</Text>;
 return (
  <View style={styles.container}>
   <Pressable accessibilityRole="button" onPress={()=>setOpen(!open)}>
    <Text>{open?'Close shared cooking request':'Ask Chef using selected shared ingredients'}</Text>
   </Pressable>
   {open?(
    <>
     <Text style={styles.copy}>Only selected pantry ingredient names are sent. Private chats, personal settings and credentials are not included in the reviewed body. Each provider request, including a tool follow-up, requires its own review.</Text>
     {items.length===0?<Text style={styles.copy}>Add at least one pantry ingredient before preparing a shared request.</Text>:items.map(item=>(
      <Pressable key={item.id} accessibilityRole="checkbox" accessibilityState={{checked:selected.includes(item.id)}} accessibilityLabel={`Share ${item.name}`} disabled={busy} onPress={()=>setSelected(old=>old.includes(item.id)?old.filter(x=>x!==item.id):[...old,item.id])} style={styles.checkbox}>
       <Text>{selected.includes(item.id)?'☑':'☐'} {item.name}</Text>
      </Pressable>
     ))}
     <Pressable accessibilityRole="button" disabled={busy||!selected.length} onPress={()=>void run()}>
      <Text>Prepare shared Chef request</Text>
     </Pressable>
     {draft?(
      <View style={styles.reviewCard}>
       <Text style={styles.reviewLine}>Recipient: {draft.recipient}</Text>
       <Text style={styles.reviewLine}>Endpoint: {draft.endpoint}</Text>
       <Text style={styles.reviewLine}>Model: {draft.model} · Purpose: {draft.purpose}</Text>
       <Text style={styles.reviewLine}>Sources: {draft.sourceRefs.join(', ')} · Policies: {draft.policyHashes.join(', ')}</Text>
       <Text style={styles.reviewLabel}>Exact request body:</Text>
       <Text selectable style={styles.bodyBox}>{draft.body}</Text>
       {draft.disagreements.length?<Text style={styles.warning}>This request disagrees with a household preference. Your override records that disagreement; it is not consent from everyone.</Text>:null}
       <View style={styles.reviewActions}>
        <Pressable accessibilityRole="button" onPress={()=>choose(true)}><Text>Approve and send this exact request</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={()=>choose(false)}><Text>Decline request</Text></Pressable>
       </View>
      </View>
     ):null}
     {status?<Text style={styles.copy}>{status}</Text>:null}
     {error?<Text accessibilityRole="alert">{error}</Text>:null}
    </>
   ):null}
  </View>
 );
}

const styles=StyleSheet.create({
 container:{gap:8},
 copy:{fontSize:13,lineHeight:19,color:'#475569'},
 checkbox:{minHeight:36,justifyContent:'center'},
 reviewCard:{padding:12,borderRadius:12,borderWidth:1,borderColor:'#e2e8f0',backgroundColor:'#f8fafc',gap:6},
 reviewLine:{fontSize:12.5,lineHeight:18,color:'#334155'},
 reviewLabel:{fontSize:13,fontWeight:'700',color:'#172033'},
 bodyBox:{fontSize:11.5,lineHeight:16,color:'#334155',padding:8,borderRadius:8,backgroundColor:'#f1f5f9'},
 warning:{fontSize:12.5,lineHeight:18,color:'#92400e'},
 reviewActions:{flexDirection:'row',flexWrap:'wrap',gap:8,marginTop:4},
});
