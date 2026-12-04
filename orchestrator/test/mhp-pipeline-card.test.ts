import assert from 'node:assert/strict';
import test from 'node:test';
import { Script } from 'node:vm';
import { renderCrmPipelineBody, type CrmWorkspaceSnapshot } from '../src/portal/crm-views.js';
import { CRM_PIPELINE_CLIENT_SOURCE } from '../src/mhp/crm-client.js';

const contactId='21111111-1111-4111-8111-111111111111';
const firstStage='31111111-1111-4111-8111-111111111111';
const secondStage='32222222-2222-4222-8222-222222222222';
const snapshot:CrmWorkspaceSnapshot={
  workspace:{id:'11111111-1111-4111-8111-111111111111',name:'Test business',timezone:'Europe/London',snapshotAt:'2026-10-29T12:00:00Z',canWrite:true},
  contacts:[],stages:[{id:firstStage,name:'New enquiry',position:0,isClosed:false},{id:secondStage,name:'Contacted',position:1,isClosed:false}],
  opportunities:[{id:'41111111-1111-4111-8111-111111111111',contactId,contactName:'Martin Test Investor',companyName:null,title:'Test lead',stageId:firstStage,
    valueMinor:0,currency:'GBP',ownerName:'Internal owner',expectedCloseDate:null,nextTaskAt:null,updatedAt:'2026-10-29T12:00:00Z',rowVersion:1,moveCommandKey:'move-test-1'}],
  tasks:[],timeline:[],
};

test('MHP card uses recorded investor needs and preserves the server stage form',()=>{
  const html=renderCrmPipelineBody(snapshot,{csrfToken:'csrf-test',mhpInvestorCards:true,conversationsAvailable:true,investorDetails:{[contactId]:{capital:'£150k available',interests:'BRR and HMOs'}}});
  assert.match(html,/Available capital<\/strong> £150k available/);
  assert.match(html,/Interested in<\/strong> BRR and HMOs/);
  assert.doesNotMatch(html,/<span>Owner<\/span>/);
  assert.match(html,/data-stage-id="32222222-2222-4222-8222-222222222222"/);
  assert.match(html,/data-opportunity-id="41111111-1111-4111-8111-111111111111"/);
  assert.match(html,/data-contact-href="\/portal\/crm\/contacts\/21111111-1111-4111-8111-111111111111" draggable="true" tabindex="0"/);
  assert.match(html,/href="\/portal\/investors\/email\?contact=21111111-1111-4111-8111-111111111111#compose"/);
  assert.match(html,/name="expected_version" value="1"/);
  assert.match(html,/name="target_stage_id" required/);
  assert.match(html,/Drag a card to another stage/);
});

test('MHP card hides email action without the workflow entitlement',()=>{
  const html=renderCrmPipelineBody(snapshot,{csrfToken:'csrf-test',mhpInvestorCards:true});
  assert.doesNotMatch(html,/href="\/portal\/investors\/email\?contact=/);
  assert.match(html,/Edit investor details/);
});

test('shared CRM cards show ownership, movement and the same activity actions',()=>{
  const options={csrfToken:'csrf-test',cardActionsAvailable:true,assignees:[{id:contactId,name:'Alicia & Sam'}]};
  const html=renderCrmPipelineBody(snapshot,options);
  assert.match(html,/Internal owner/);
  assert.match(html,/draggable="true"/);
  assert.match(html,/Log conversation/);
  assert.match(html,/Add note/);
  assert.match(html,/Add task/);
  assert.match(html,/Alicia &amp; Sam/);
  assert.doesNotMatch(html,/class="crm-opportunity mhp-investor-card"/);
  const viewer=renderCrmPipelineBody({...snapshot,workspace:{...snapshot.workspace,canWrite:false}},options);
  assert.doesNotMatch(viewer,/<form class="crm-(?:card-activity|move)-form"|draggable="true"/);
});

test('marketing cards hide member finance controls while eligible shared CRM cards retain them',()=>{
  const options={csrfToken:'csrf-test',financeAvailable:true};
  const marketing=renderCrmPipelineBody(snapshot,{...options,mhpMarketingCards:true});
  assert.doesNotMatch(marketing,/Indicative finance|href="\/portal\/crm\/opportunities\/[^\"]+\/finance"/);
  assert.match(marketing,/data-opportunity-id=/);
  const shared=renderCrmPipelineBody(snapshot,options);
  assert.match(shared,/href="\/portal\/crm\/opportunities\/41111111-1111-4111-8111-111111111111\/finance">Indicative finance/);
});

test('MHP client script is valid and submits the existing stage form',()=>{
  assert.doesNotThrow(()=>new Script(CRM_PIPELINE_CLIENT_SOURCE));
  assert.match(CRM_PIPELINE_CLIENT_SOURCE,/form\.requestSubmit\(submit\)/);
  assert.match(CRM_PIPELINE_CLIENT_SOURCE,/fetch\(form\.action/);
});
