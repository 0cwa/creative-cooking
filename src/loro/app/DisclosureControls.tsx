import {useContext,useEffect,useMemo,useState} from 'react';
import {View} from 'react-native';
import {Pressable,Text,TextInput} from '@/theme/primitives';
import {StyleSheet} from '@/theme/StyleSheet';
import {LoroWorkspaceValue} from './WorkspaceStatus';
import {prepareInitialPolicy,acceptInitialPolicy} from '../disclosure/setup.mjs';
import {disclosureGateway} from '../disclosure/gateway.mjs';
import {DisclosureReview} from '../disclosure/DisclosureReview';

function describePolicy(policy:any) {
 const access=Array.isArray(policy?.access)?policy.access:[];
 const externalRecipients=access
  .filter((entry:any)=>Array.isArray(entry?.destinations)&&entry.destinations.includes('external'))
  .flatMap((entry:any)=>Array.isArray(entry?.recipients)?entry.recipients:[]);
 const rules=Array.isArray(policy?.rules)?policy.rules:[];
 const blocked=rules.some((rule:any)=>rule?.enforcement==='block');
 const electorateCount=Array.isArray(policy?.requirements?.electorate)?policy.requirements.electorate.length:1;
 const threshold=typeof policy?.requirements?.threshold==='number'?policy.requirements.threshold:1;
 return {
  externalRecipients,
  processingMode:externalRecipients.length
   ? `On-device plus ${externalRecipients.join(', ')}`
   : 'On-device only (no external endpoints permitted)',
  enforcementLabel:blocked
   ? 'External processing blocked'
   : 'Prefer on-device (overrides recorded if used)',
  approvalLabel:`${threshold} of ${electorateCount} adult${electorateCount===1?'':'s'}`,
  checkpointShort:typeof policy?.checkpoint==='string'?policy.checkpoint.slice(0,12):'unknown',
 };
}

function PolicySummary({title,policy}:{title:string;policy:any}) {
 const [showRaw,setShowRaw]=useState(false);
 const summary=describePolicy(policy);
 return (
  <View style={styles.summaryCard}>
   <Text style={styles.summaryTitle}>{title}</Text>
   <Text style={styles.summaryRow}><Text style={styles.summaryLabel}>Processing: </Text>{summary.processingMode}</Text>
   <Text style={styles.summaryRow}><Text style={styles.summaryLabel}>Rule: </Text>{summary.enforcementLabel}</Text>
   <Text style={styles.summaryRow}><Text style={styles.summaryLabel}>Approvals required: </Text>{summary.approvalLabel}</Text>
   <Text style={styles.summaryMeta}>Applies prospectively from checkpoint {summary.checkpointShort}…</Text>
   <Pressable accessibilityRole="button" onPress={()=>setShowRaw(open=>!open)} style={styles.detailsToggle}>
    <Text style={styles.detailsToggleText}>{showRaw?'Hide technical policy details':'Show technical policy details'}</Text>
   </Pressable>
   {showRaw?<Text selectable style={styles.rawJson}>{JSON.stringify(policy,null,2)}</Text>:null}
  </View>
 );
}

export function DisclosureControls({items}:{items:{id:string;name:string}[]}) {
 const workspace=useContext(LoroWorkspaceValue),[current,setCurrent]=useState<any>(null),[draft,setDraft]=useState<any>(null),[endpoint,setEndpoint]=useState(''),[block,setBlock]=useState(false),[error,setError]=useState(''),[open,setOpen]=useState(false),[pending,setPending]=useState<number|null>(null);
 const withCurrent=useMemo(()=>(fn:()=>Promise<any>)=>workspace.householdPairing?.selection?.withCurrent
  ? workspace.householdPairing.selection.withCurrent(workspace.householdPairing.selectedHousehold?workspace.household.scope.scopeId:null,fn)
  : fn(),[workspace]);
 const gateway=useMemo(()=>disclosureGateway({runtime:workspace.household,service:workspace.disclosure,provider:workspace.disclosureProvider,randomId:()=>crypto.randomUUID(),withCurrent}),[workspace,withCurrent]);
 const refresh=async()=>{const active=await workspace.disclosure.active();setCurrent(active.record);const result=await workspace.household.storage.listDisclosurePending(workspace.household.scope.scopeId);if(!result.ok)throw Error(result.error);setPending(result.value.length)};
 useEffect(()=>{let live=true;void refresh().catch(e=>{if(live)setError(e instanceof Error?e.message:'Could not load policy')});return()=>{live=false}},[workspace]);
 const prepare=async()=>{setError('');try{const active=await workspace.disclosure.active(),next=await prepareInitialPolicy({service:workspace.disclosure,endpoint:endpoint.trim()||null,enforcement:block?'block':'preference'});setDraft({...next,predecessor:active.record.policyHash})}catch(e){setError(e instanceof Error?e.message:'Could not prepare change')}};
 const accept=async()=>{setError('');try{await acceptInitialPolicy({service:workspace.disclosure,provider:workspace.disclosureProvider,deviceId:workspace.deviceId,policy:draft,explicit:true});setDraft(null);await refresh()}catch(e){setError(e instanceof Error?e.message:'Could not accept change')}};
 return (
  <View style={styles.container}>
   <Text accessibilityRole="header" style={styles.heading}>Household processing policy</Text>
   <Text style={styles.copy}>Changes apply prospectively. Earlier source restrictions remain in effect. This preview can change policy when the household has one adult; larger households require their accepted approval threshold.</Text>
   {current?<PolicySummary title="Current accepted policy" policy={current.policy}/>:<Text style={styles.copy}>Loading policy…</Text>}
   <TextInput accessibilityLabel="Permitted external recipient endpoint" placeholder="Optional recipient endpoint" value={endpoint} onChangeText={x=>{setEndpoint(x);setDraft(null)}} style={styles.input}/>
   <Pressable accessibilityRole="checkbox" accessibilityState={{checked:block}} onPress={()=>{setBlock(!block);setDraft(null)}} style={styles.checkbox}>
    <Text style={styles.checkboxText}>{block?'☑':'☐'} Block external processing</Text>
   </Pressable>
   <Pressable accessibilityRole="button" onPress={()=>void prepare()} style={styles.button}>
    <Text style={styles.buttonText}>Review policy change</Text>
   </Pressable>
   {draft?(
    <View style={styles.draftWrap}>
     <PolicySummary title="Draft policy change" policy={draft}/>
     <Pressable accessibilityRole="button" onPress={()=>void accept()} style={styles.primaryButton}>
      <Text style={styles.primaryButtonText}>Accept policy change</Text>
     </Pressable>
    </View>
   ):null}
   <Text style={styles.copy}>{pending===null?'Checking pending updates…':`${pending} incoming update${pending===1?'':'s'} waiting: the policy governing their offline creation cannot yet be proven. Their encrypted bytes remain stored.`}</Text>
   <Pressable accessibilityRole="button" disabled={!current||workspace.readOnly} onPress={()=>setOpen(!open)} style={[styles.button,(!current||workspace.readOnly)&&styles.buttonDisabled]}>
    <Text style={styles.buttonText}>{open?'Close external cooking request':'Review an external cooking request'}</Text>
   </Pressable>
   {open?(
    <>
     <Text style={styles.copy}>This one-request preview sends only selected pantry names. It does not enable Chef provider conversations or tool follow-ups.</Text>
     <DisclosureReview gateway={gateway} items={items}/>
    </>
   ):null}
   {error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}
  </View>
 );
}

const styles=StyleSheet.create({
 container:{gap:10},
 heading:{fontSize:16,fontWeight:'700',color:'#172033'},
 copy:{fontSize:13,lineHeight:19,color:'#475569'},
 summaryCard:{padding:12,borderRadius:12,borderWidth:1,borderColor:'#e2e8f0',backgroundColor:'#f8fafc',gap:6},
 summaryTitle:{fontSize:14,fontWeight:'700',color:'#172033'},
 summaryRow:{fontSize:13,lineHeight:19,color:'#334155'},
 summaryLabel:{fontWeight:'700',color:'#172033'},
 summaryMeta:{fontSize:12,color:'#64748b'},
 detailsToggle:{alignSelf:'flex-start',paddingVertical:4},
 detailsToggleText:{fontSize:12,fontWeight:'600',color:'#166534',textDecorationLine:'underline'},
 rawJson:{fontSize:11,lineHeight:16,color:'#334155',padding:8,borderRadius:8,backgroundColor:'#f1f5f9'},
 input:{minHeight:44,borderRadius:10,borderWidth:1,borderColor:'#e2e8f0',backgroundColor:'white',color:'#172033',paddingHorizontal:12,paddingVertical:10,fontSize:14},
 checkbox:{minHeight:40,justifyContent:'center'},
 checkboxText:{fontSize:14,color:'#172033'},
 button:{minHeight:44,paddingHorizontal:14,paddingVertical:10,borderRadius:12,backgroundColor:'#f1f5f9',alignItems:'center',justifyContent:'center'},
 buttonDisabled:{opacity:0.5},
 buttonText:{fontSize:14,fontWeight:'700',color:'#172033'},
 primaryButton:{minHeight:44,paddingHorizontal:14,paddingVertical:10,borderRadius:12,backgroundColor:'#166534',alignItems:'center',justifyContent:'center'},
 primaryButtonText:{fontSize:14,fontWeight:'700',color:'white'},
 draftWrap:{gap:8},
 error:{fontSize:13,color:'#b91c1c',fontWeight:'600'},
});
