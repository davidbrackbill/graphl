// A small stand-in for Alloy: it evaluates the generated .als text itself, and compares each step with the engine's.
// It understands only the subset of Alloy we generate, and doesn't replace a run in the real thing.
module.exports = G => {
const fs = require('fs');
function model(text){
 const ex={};for(const m of text.matchAll(/^\/\/   (\w+): (.*)$/gm))ex[m[1]]=(()=>{try{return JSON.parse(m[2])}catch{return m[2]}})();
 const src=text.replace(/\/\/.*$/gm,''),sigs={},defs={},facts={},cmds={};
 for(const m of src.matchAll(/one sig ([\w, \n]+?) extends (\w+)/g))sigs[m[2]]=m[1].split(',').map(x=>x.trim());
 const tk=s=>s.match(/\w+|->|\+\+|[^\s\w]/g);
 for(const m of src.matchAll(/^(fact|pred|fun|run|check) (\w+)/gm)){let i=m.index+m[0].length;const open=m[1]==='fun'||m[1]==='pred'||1?src.indexOf('{',i):0;const head=src.slice(i,open);let d=0,j=open;for(;;j++){if(src[j]==='{')d++;if(src[j]==='}'&&!--d)break}
  const args=[...head.matchAll(/(\w+): (?:set )?Task( -> State)?/g)].map(a=>a[1]);const body=tk(src.slice(open+1,j)),o={args:m[1]==='pred'?args:[],body:parse(body,m[1]==='fun')};(m[1]==='fact'?facts:m[1]==='run'||m[1]==='check'?cmds:defs)[m[2]]=o}
 return {ex,sigs,defs,facts,cmds}}
function parse(t,isExpr){let p=0;const at=(...x)=>x.includes(t[p]),eat=x=>t[p]===x?(p++,true):false,want=x=>{if(!eat(x))throw Error(`want ${x} got ${t.slice(p-5,p+5).join(' ')}`)};
 const block=()=>{const l=[];while(p<t.length&&!at('}'))l.push(or());return l.length===1?l[0]:{o:'and',l}};
 const or=()=>{const l=[imp()];while(eat('or'))l.push(imp());return l.length>1?{o:'or',l}:l[0]};
 const imp=()=>{const a=and();if(eat('implies')){const b=imp();return eat('else')?{o:'if',a,b,c:imp()}:{o:'if',a,b}}return a};
 const and=()=>{const l=[neg()];while(eat('and'))l.push(neg());return l.length>1?{o:'and',l}:l[0]};
 const neg=()=>{if(eat('not'))return{o:'not',a:neg()};if(at('always','eventually')){const o=t[p++];return{o,a:neg()}}
  if(at('all','some','no')){const o=t[p++];if(/^\w+$/.test(t[p])&&t[p+1]===':'){const v=t[p];p+=2;const d=ex();want('|');return{o:'q',k:o,v,d,b:or()}}return{o:'is',k:o,e:ex()}}
  const a=ex();if(at('=','in','<','>')){const o=t[p++];return{o:'cmp',k:o,a,b:ex()}}return a};
 const L=(ops,next)=>()=>{let a=next();while(at(...ops)){const o=t[p++];a={o,a,b:next()}}return a};
 const un=()=>eat('^')?{o:'^',a:un()}:post0();
 const prim=()=>{if(eat('(')){const e=or();want(')');return e}if(eat('{')){const v=t[p++];want(':');const d=ex();want('|');const b=or();want('}');return{o:'set',v,d,b}}if(eat('#')){return{o:'#',a:and2()}}if(/^\d+$/.test(t[p]))return{o:'num',n:+t[p++]};if(!/^\w+$/.test(t[p]||''))throw Error('unexpected '+t.slice(p-6,p+4).join(' '));return{o:'id',v:t[p++]}};
 const post0=()=>{let a=prim();if(eat("'"))a={o:"'",a};return a};
 const post=()=>{let a=un();for(;;){if(eat('.'))a={o:'.',a,b:un()};else if(eat('[')){const x=ex();want(']');a={o:'call',a,x}}else return a}};
 const arrow=L(['->'],post),and2=L(['&'],arrow),ov=L(['++'],and2),ex=L(['+','-'],ov);
 const r=block();if(p<t.length)throw Error('left over '+t.slice(p).join(' '));return r}
function evaluator(m){const T=m.sigs.Task,uni={};for(const k in m.sigs)m.sigs[k].forEach(x=>uni[x]=new Set([x]));uni.Task=new Set(T);uni.none=new Set();
 const statics={};for(const l of m.facts.graph.body.l||[m.facts.graph.body])statics[l.a.v]=null;
 const E=(e,c)=>{switch(e.o){
  case 'id':if(e.v in c.v)return c.v[e.v];if(c.s&&e.v in c.s)return(c.primed?c.n:c.s)[e.v];if(e.v in uni)return uni[e.v];if(statics[e.v])return statics[e.v];if(m.defs[e.v])return E(m.defs[e.v].body,{...c,v:{}});throw Error('unknown '+e.v);
  case "'":return E(e.a,{...c,primed:true});
  case 'num':return e.n;case '#':return E(e.a,c).size;
  case '+':{return new Set([...E(e.a,c),...E(e.b,c)])}case '-':{const b=E(e.b,c);return new Set([...E(e.a,c)].filter(x=>!b.has(x)))}case '&':{const b=E(e.b,c);return new Set([...E(e.a,c)].filter(x=>b.has(x)))}
  case '->':{const b=[...E(e.b,c)];return new Set([...E(e.a,c)].flatMap(x=>b.map(y=>x+'|'+y)))}
  case '++':{const b=E(e.b,c),k=new Set([...b].map(x=>x.split('|')[0]));return new Set([...[...E(e.a,c)].filter(x=>!k.has(x.split('|')[0])),...b])}
  case '.':{const a=[...E(e.a,c)],b=[...E(e.b,c)],o=new Set();for(const x of a)for(const y of b){const X=x.split('|'),Y=y.split('|');if(X.at(-1)===Y[0]){const z=[...X.slice(0,-1),...Y.slice(1)];o.add(z.join('|'))}}return o}
  case '^':{let r=new Set(E(e.a,c)),n=-1;while(n!==r.size){n=r.size;for(const x of [...r])for(const y of [...r]){const[a,b]=x.split('|'),[d,f]=y.split('|');if(b===d)r.add(a+'|'+f)}}return r}
  case 'set':return new Set([...E(e.d,c)].filter(x=>E(e.b,{...c,v:{...c.v,[e.v]:new Set([x])}})));
  case 'call':{const d=m.defs[e.a.v];return E(d.body,{...c,v:{[d.args[0]]:E(e.x,c)}})}
  case 'and':return e.l.every(x=>E(x,c));case 'or':return e.l.some(x=>E(x,c));case 'not':return !E(e.a,c);
  case 'if':return E(e.a,c)?E(e.b,c):e.c?E(e.c,c):true;case 'always':case 'eventually':return E(e.a,c);
  case 'is':{const n=E(e.e,c).size;return e.k==='some'?n>0:n===0}
  case 'q':{const f=x=>E(e.b,{...c,v:{...c.v,[e.v]:new Set([x])}}),d=[...E(e.d,c)];return e.k==='all'?d.every(f):e.k==='some'?d.some(f):!d.some(f)}
  case 'cmp':{const a=E(e.a,c),b=E(e.b,c);if(e.k==='<')return a<b;if(e.k==='>')return a>b;if(typeof a==='number')return a===b;const sub=[...a].every(x=>b.has(x));return e.k==='in'?sub:sub&&a.size===b.size}}throw Error(e.o)};
 for(const l of m.facts.graph.body.l||[m.facts.graph.body])statics[l.a.v]=E(l.b,{v:{}});return{E,statics}}
function compare(name,src,ask){const g=G.load(src),text=G.alloy(g,ask),m=model(text),{E,statics}=evaluator(m),T=m.sigs.Task,name2=Object.fromEntries(g.tasks.map((n,i)=>[n,T[i]]));
 const prev=Object.keys(m.defs).length&&/last_state/.test(text);
 const says=(k,n)=>[...statics[k]].filter(x=>x.startsWith(name2[n]+'|')).map(x=>x.split('|')[1]);
 // the previous run: a few random endings
 const pasts=prev?[0,1,2,3,4,5].map(i=>{const st={},sd={};for(const n of g.tasks){const s=i?['pass','fail','skipped','blocked'][Math.random()*4|0]:'pass';const o=s==='pass'?says('pass_says',n):s==='fail'?says('fail_says',n):['nothing'];if(!o.length){st[n]='skipped';sd[n]='nothing'}else{st[n]=s;sd[n]=i?o[Math.random()*o.length|0]:'nothing'}}return{st,sd}}):[null];
 let steps=0,wrong=0,states=0,longest=0,cut=false,askEver=false,askEngine=false,never=true;
 for(const past of pasts){const rel=(o)=>new Set(g.tasks.map(n=>name2[n]+'|'+o[n]));const extra=past?{last_state:rel(past.st),last_said:rel(past.sd)}:{};Object.assign(statics,extra);
  const val=o=>Object.fromEntries(g.tasks.filter(n=>o[n]!=='nothing').map(n=>[n,m.ex[o[n]]]));const at=past?()=>({state:past.st,value:val(past.sd),rounds:{},going:false}):undefined;
  const live=s=>({state:s.st,value:val(s.sd),rounds:s.r,at});
  const vars=s=>({state:rel(s.st),said:rel(s.sd),round:new Set(g.tasks.map(n=>name2[n]+'|round_'+(Math.min(s.r[n]||1,m.sigs.Round.length))))});
  const succ=s=>{const l=live(s),c=()=>structuredClone(s);if(G.broken(g,l).length)return[c()];const x=G.step(g,l);
   if(x.skipped.length||x.blocked.length){const t=c();x.skipped.forEach(n=>t.st[n]='skipped');x.blocked.forEach(n=>t.st[n]='blocked');return[t]}
   if(x.again.length){const{to,tasks}=x.again[0],t=c();if(g.tables.get('rounds').has(to))t.r[to]=(t.r[to]||1)+1;tasks.forEach(n=>{t.st[n]='waiting';t.sd[n]='nothing'});return[t]}
   if(x.start.length){if(!g.rules.length){const t=c();x.start.forEach(n=>t.st[n]='running');return[t]}return[...x.start,...x.held].map(n=>{const t=c();t.st[n]='running';return t}).filter(t=>!G.broken(g,live(t)).length)}
   const run=g.tasks.filter(n=>s.st[n]==='running');if(!run.length)return[c()];return run.flatMap(n=>[...says('pass_says',n).map(a=>['pass',a]),...says('fail_says',n).map(a=>['fail',a])].map(([st,a])=>{const t=c();t.st[n]=st;t.sd[n]=a;return t}))};
  const key=s=>JSON.stringify([s.st,s.sd,g.tasks.map(n=>s.r[n]||1)]);const first={st:Object.fromEntries(g.tasks.map(n=>[n,'waiting'])),sd:Object.fromEntries(g.tasks.map(n=>[n,'nothing'])),r:{}};
  if(!E(m.facts.first.body,{v:{},s:vars(first),n:vars(first)}))wrong++;if(past&&!E(m.facts.other_runs.body,{v:{}}))wrong++;
  const depth=new Map([[key(first),0]]),todo=[first],kids=new Map(),K={};const ok=(a,b)=>E(m.facts.steps_.body,{v:{},s:vars(a),n:vars(b)});
  while(todo.length){const s=todo.shift(),k=key(s);states++;const next=succ(s),ks=next.map(key);kids.set(k,ks);if(states>2500){cut=true;break}
   if(ask){const c={v:{},s:vars(s),n:vars(s)};const a=E(m.cmds.my_query.body,c),q=G.query(g,ask,live(s)),b=typeof q==='boolean'?q:q.items.length>0;if(a!==b)wrong++;askEver||=a}
   for(const t of next){steps++;if(!ok(s,t)){wrong++;if(wrong<3)console.log('  engine allows, model forbids',JSON.stringify(s),JSON.stringify(t))}const q=key(t);if(!depth.has(q)){depth.set(q,1);todo.push(t)}}
   for(let i=0;i<4;i++){const t=structuredClone(next[Math.random()*next.length|0]),n=g.tasks[Math.random()*g.tasks.length|0];if(i%2){t.st[n]=G.STATES[Math.random()*6|0]}else if(i){const o=['nothing',...says('pass_says',n)];t.sd[n]=o[Math.random()*o.length|0]}else{Object.assign(t,structuredClone(s))}if(!ks.includes(key(t))){steps++;if(ok(s,t)){wrong++;if(wrong<3)console.log('  model allows, engine forbids',JSON.stringify(s),JSON.stringify(t))}}}}
  if(!cut){const memo=new Map(),go=new Set(),L=k=>{if(memo.has(k))return memo.get(k);if(go.has(k))return Infinity;go.add(k);const d=Math.max(0,...kids.get(k).filter(x=>x!==k).map(x=>1+L(x)));go.delete(k);memo.set(k,d);return d};longest=Math.max(longest,L(key(first)))}}
 const scope=+/1\.\.(\d+) steps/.exec(text)[1];return{states,steps,wrong,longest:cut?0:longest+1,scope,possible:askEver}}
return { compare };
};
