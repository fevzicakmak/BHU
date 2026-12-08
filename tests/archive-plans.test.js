const test=require('node:test'),assert=require('node:assert/strict'),C=require('../core.js');
const account={id:'a',name:'Ana kasa',parentId:null,createdAt:'2026-12-08T00:00:00Z'};
const doc={id:'doc1',name:'fatura.txt',type:'text/plain',size:3,url:'data:text/plain;base64,YWJj'};
const plan={id:'p',kasaId:'a',type:'expense',amountCents:2500000,title:'Eğitim',category:'Eğitim',customerName:'Okul',description:'Ocak taksiti',startDate:'2027-01-15',frequency:'once',endDate:'',settled:[],attachments:[doc],archived:false};
const s={version:2,kasalar:[account],transactions:[],plans:[plan],activeKasaId:'a'};
test('planned customer, description and document round-trip',()=>{const n=C.normalizeState(JSON.parse(JSON.stringify(s)));assert.equal(n.plans[0].customerName,'Okul');assert.equal(n.plans[0].description,'Ocak taksiti');assert.deepEqual(n.plans[0].attachments,[doc]);});
test('archive excludes future plan but restores it without loss',()=>{const p={...plan,archived:true};assert.equal(C.planOccurrences(p,'2026-12-08','2027-02-01').length,0);assert.equal(C.planOccurrences({...p,archived:false},'2026-12-08','2027-02-01').length,1);});
test('archive actual keeps balance and snapshot',()=>{const t={id:'t',kasaId:'a',type:'income',amountCents:5000000,date:'2026-12-08',createdAt:'2026-12-08T00:00:00Z',archived:true};const n=C.normalizeState({...s,transactions:[t]});assert.equal(n.transactions[0].archived,true);assert.equal(C.totals(n.transactions).balance,5000000);});
test('duplicate document IDs rejected across records',()=>{assert.throws(()=>C.normalizeState({...s,plans:[plan,{...plan,id:'p2'}]}));});
