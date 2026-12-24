"""Plays the combos of the home page in the duel engine and writes site/archetypes.json.

  python3 tools/combos.py <CardScripts> site/archetypes.json

Needs CardScripts with ZedjaCustomCards and BabelCDB beside it, and `loadcheck.py setup` of its card scripting tools once.
It stops when a move isn't possible, so run it again after a change of these cards.
"""
import sys,json
sys.path.insert(0,sys.argv[1]+'/.claude/skills/edopro-card-scripting/tools')
from scenario import *
import duelsim
from duelsim import MSG
class P(Scripted):
	def on_select_place(self,duel,m):
		d=m.data; pl=duelsim.free_places(d['flag'],d['player'])
		pl.sort(key=lambda p:(p[0]!=d['player'],[2,1,3,0,4,5,6,7].index(p[2])))
		return bytes(pl[0])
import scenario; scenario.Scripted=P
A=dict(P=270000000,W=270000100,S=270000200,L=270000300,B=270000400,M=270000500)
def c(k,n):return A[k]+n
DB=duelsim.DB
def run(key,hand,deck,extra,steps,opp=1):
	d=new_duel(observer=False)
	for n in hand:d.add(c(key,n),0,'hand')
	for n in deck:d.add(c(key,n),0,'deck')
	for n in extra:d.add(c(key,n),0,'extra')
	if key=='W':d.lua('Debug.AddCard(97268402,1,1,LOCATION_MZONE,2,POS_FACEUP_ATTACK)','s.lua')
	for i in range(opp):d.lua(f"Debug.AddCard(12580477,1,1,LOCATION_SZONE,{i+1},POS_FACEDOWN_DEFENSE)","s.lua")
	filler(d,0);filler(d,1);begin(d);out=[]
	for cap,st in steps:
		a=len(d.messages);play(d,st)
		mv=[]
		for m in d.messages[a:]:
			if m.name=='MOVE':
				x=m.data;f=x['prev'];t=x['cur'];mv.append([x['code'],f['con'],f['loc'],f['seq'],t['con'],t['loc'],t['seq'],t['pos'],hex(x['reason'])])
			elif m.name=='CHAINING':mv.append(['chain',m.data['code']])
		out.append((cap,mv))
	assert not d.errors,d.errors
	s=d.state()
	return dict(steps=out,state={f'{k[0]}{k[1]}':v for k,v in s.items() if k!='lp'},hand=[c(key,n) for n in hand])
C={}
def a(k,n,i=None):return Act(c(k,n),i)
def pk(k,*n):return Pick(*[c(k,x) for x in n])
def combo(name,*x,**k):
	try:C[name]=run(*x,**k)
	except Exception as e:sys.exit(f'{name}: {type(e).__name__} {e}')
def play_all():
	combo('Wiccanthrope','W',[1],[3,6,7,2],[9,10],[
	 ('ss',[Summon(c('W',1)),a('W',1),pk('W',3)]),
	 ('befaist',[Summon(c('W',3)),a('W',3),pk('W',6)]),
	 ('reason',[a('W',6),pk('W',1,3),pk('W',9),a('W',9),pk('W',6)]),
	 ('negate',[a('W',9),pk('W',3),Pick(97268402),Answer(True),pk('W',6),a('W',6),pk('W',7)]),
	 ('climb',[Summon(c('W',10))]),
	 ('flame',[a('W',10),pk('W',1),pk('W',3)]),
	])
	combo('Prismiant','P',[1,9],[2,3,6],[5,10],[
	 ('ns',[Summon(c('P',1),'summon'),a('P',1),pk('P',2),a('P',2),pk('P',3)]),
	 ('flan',[Summon(c('P',5)),pk('P',2),pk('P',1)]),
	 ('spectrum',[a('P',3),pk('P',6),a('P',6),pk('P',2)]),
	 ('vib',[a('P',9),pk('P',10),pk('P',9),pk('P',6),a('P',10)]),
	],opp=3)
	combo('Ashens','S',[6],[5,8],[9,10],[
	 ('art',[Summon(c('S',6)),a('S',6),pk('S',5),Answer(True),pk('S',8),a('S',5),a('S',5),Pick(12580477)]),
	 ('ll',[Summon(c('S',9)),pk('S',6,5),a('S',9),pk('S',5)]),
	 ('king',[Summon(c('S',10)),pk('S',9,5,8),a('S',9),a('S',8)]),
	])
	combo('Lavoisier','L',[1],[4,3,8,6,7],[12,11,14],[
	 ('ns',[Summon(c('L',1),'summon'),a('L',1),pk('L',4)]),
	 ('stephen',[Summon(c('L',12)),pk('L',1),a('L',12),pk('L',3),a('L',3),pk('L',4),pk('L',8)]),
	 ('erwin',[Summon(c('L',11)),pk('L',12,3)]),
	 ('ruth',[Summon(c('L',14))]),
	 ('sphere',[a('L',8),pk('L',6)]),
	 ('ritual',[a('L',8),pk('L',7),pk('L',6)]),
	])
	combo('BuildRider','B',[2],[3,9],[12,13],[
	 ('kiryu',[Summon(c('B',2),'summon'),a('B',2),pk('B',9)]),
	 ('rt',[Summon(c('B',12)),a('B',12),pk('B',3)]),
	 ('ryuga',[Summon(c('B',3))]),
	 ('spark',[Summon(c('B',13)),pk('B',12,3),a('B',3)]),
	 ('set',[Summon(c('B',9),'sset')]),
	])
	combo('Milacresy','M',[7,6],[5,1],[12,13],[
	 ('sac',[a('M',7),pk('M',5),Answer(True),a('M',5),pk('M',6),pk('M',1)]),
	 ('ser',[Summon(c('M',1)),a('M',1),pk('M',6)]),
	 ('doll',[Summon(c('M',6),'summon')]),
	 ('layah',[Summon(c('M',12)),pk('M',6),pk('M',1),a('M',6)]),
	 ('cer',[Summon(c('M',13)),pk('M',6),pk('M',5),a('M',13),pk('M',7,1,5,6)]),
	])

play_all()
C=json.loads(json.dumps(C))
D=[
 dict(key='Prismiant',id='prismiant',b=0,line='Rock monsters that bring each other out and Synchro Summon twice in one turn.',fan=[10,5,11],steps=[
  (0,None,'Normal Summon Subjugator. It brings out Domineering from the Deck, which adds Spectrum to the hand.'),
  (1,None,'Levels 4 and 5 become Flanirror: 4000 ATK, and only Prismiant cards affect it.'),
  (2,None,'Spectrum brings out Emperor from the Deck. Emperor returns Domineering to the hand.'),
  (3,None,'Predominant joins from the hand and makes Vibranirror with Emperor. It destroys every other card on the field.')],
  end='7000 ATK on the field, and nothing in the way.'),
 dict(key='Wiccanthrope',id='wiccanthrope',b=100,line='Every Spell works twice: when you play it, and again when it is banished.',fan=[9,10,12],steps=[
  (0,None,'Rothockear Special Summons itself and sends Befaist from the Deck to the GY.'),
  (1,None,'Befaist comes back from the GY and adds Reason to the hand.'),
  (2,None,'Reason turns both into Spedallacer, which takes Reason back from the GY.'),
  (3,None,'Spedallacer negates an opposing card, then banishes Reason to deal 500 damage. Banished, Reason adds Enchantment.'),
  (4,None,'Spedallacer becomes Sperelfler. Your Wiccanthrope monsters gain 300 ATK for each banished Spell.'),
  (5,None,'Sperelfler brings Befaist back from the GY.')],
  end='2800 and 1800 ATK on the field, and Enchantment ready to destroy a card.'),
 dict(key='Ashens',id='ashens',b=200,line='Zombies that rise again when they fall, and wait among your Spells until they are needed.',fan=[5,10,9],steps=[
  (0,(0,2),'With an empty field, Artorias Special Summons itself. It sends Ornstein to the GY and places Yhorm among your Spells.'),
  (0,(2,9),'Ornstein rises at once and destroys an opposing card.'),
  (1,None,'Artorias and Ornstein become Lothric & Lorian, who call Ornstein back.'),
  (2,(0,1),'Ornstein, the brothers and Yhorm, still among the Spells, become The True Ashens - King.'),
  (2,(1,9),'Lothric & Lorian and Yhorm rise again beside the King.')],
  end='3500, 2200 and 2000 ATK. Each turn, the King can take a monster from either GY.'),
 dict(key='Lavoisier',id='lavoisier',b=300,line='Nothing is lost: what you use waits in the Extra Deck or the GY for its next form.',fan=[15,14,13],steps=[
  (0,None,'Normal Summon Proust and add Isaac to the hand.'),
  (1,(0,2),'Proust becomes Stephen and waits face-up in the Extra Deck. Stephen brings out Bertha.'),
  (1,(2,9),'Bertha destroys Isaac in the hand to add Sphere Field.'),
  ((2,3),None,'Stephen and Bertha become Erwin, and Erwin becomes the material of Rutherford.'),
  ((4,5),None,'Sphere Field adds Arsenal I.S.A.A.C., then Tributes it to Ritual Summon Arsenal P.R.O.U.S.T. from the Deck.')],
  end='On the opponent\'s turn, P.R.O.U.S.T. negates a monster effect and Rutherford destroys a card.'),
 dict(key='BuildRider',id='build-rider',b=400,line='A rider changes form again and again, and each form has two Attributes.',fan=[14,13,12],steps=[
  (0,None,'Normal Summon Kiryu and add Oh, No! to the hand.'),
  (1,None,'Kiryu alone counts as two materials for Rabbit Tank, which adds Ryuga.'),
  ((2,3),None,'Ryuga joins in. Both become Rabbit Tank Sparkling, and Ryuga comes back from the GY.'),
  (4,None,'Set Oh, No! to negate the next card.')],
  end='Sparkling can attack every monster, and the opponent can\'t respond during the Battle Phase.'),
 dict(key='Milacresy',id='milacresy',b=500,line='The GY and the banished cards are a second hand that keeps refilling.',fan=[10,12,13],steps=[
  (0,(0,2),'With an empty field, Sacrifice brings out Zaara from the Deck.'),
  (0,(2,9),'Zaara sends Obnoxious Doll to the GY and adds Serenayi.'),
  ((1,2),None,'Serenayi Special Summons itself and takes the Doll back. Then Normal Summon the Doll.'),
  (3,None,'Serenayi and the Doll become Layah. The Doll returns from the GY.'),
  (4,None,'Zaara and the Doll become Ceronius, which shuffles four cards into the Deck and draws two.')],
  end='3000 and 2800 ATK, two new cards, and Layah ready to negate and destroy a monster.'),
]
NAMES={i:DB.name(i) for i in DB.custom if 270000000<=i<270000600 and i%100<99 and i!=270000099 and not DB.type(i)&0x4000}
out=[]
for d in D:
  c=C[d['key']];inst=[];n=[0]
  def new(code,con,loc,seq,back=False,pos=1):
    n[0]+=1;x=dict(i=len(inst),code=code,con=con,loc=loc,seq=seq,pos=pos,z=n[0],back=back,host=None);inst.append(x);return x
  opp=lambda code:code<270000000
  for h in c['hand']:new(h,0,2,0)
  # opponent's cards from the first moves / fixed set-up
  if d['key']=='Wiccanthrope':new(0,1,4,2,True)
  for i in range({'Prismiant':3,'Wiccanthrope':0}.get(d['key'],1)):new(0,1,8,i+1,True)
  def place(x):
    l=x['loc'];s=x['seq'];b=0
    if x['con']==1:
      if l in(4,8):return [5-s,0,1,x['z'],0]
      return [5-s,-.6,1,x['z'],1]
    if x['host']is not None:
      h=inst[x['host']];p=place(h);k=[y['i'] for y in inst if y['host']==h['i']];q=k.index(x['i'])+1
      return [round(p[0]+.13*q,2),round(p[1]+.09*q,2),0,-q,0]
    if l==4:p=[1+s,2] if s<5 else [2 if s==5 else 4,1]
    elif l==8:p=[1+s,3] if s<5 else [0,2]
    elif l==16:p=[6,2]
    elif l==32:p=[6,1]
    elif l==1:p=[6,3];b=1
    elif l==64:p=[0,3];b=0 if x['pos']&5 else 1
    elif l==2:
      H=sorted((y for y in inst if y['con']==0 and y['loc']==2),key=lambda y:y['z']);k=H.index(x);p=[round(3+(k-(len(H)-1)/2)*.95,2),4.12]
    if x['pos']==10 and l==8:b=1
    if x['back']:b=1
    return [*p,b,x['z'],0]
  def snap():return [place(x) for x in inst]
  frames=[];steps=[]
  first=len(inst)
  def find(code,con,loc):
    m=[x for x in inst if (x['code']==code or (opp(code) and x['con']==1)) and x['con']==con and (x['host'] is not None if loc&128 else x['host'] is None and x['loc']==loc)]
    return m[0] if m else None
  allf=[]
  for (si,rng,cap) in d['steps']:
    mv=[]
    for q in (si if isinstance(si,tuple) else (si,)):mv+=c['steps'][q][1]
    if rng:
      segs=[[]]
      for m in mv:
        if m[0]=='chain':segs.append([m])
        else:segs[-1].append(m)
      mv=[m for s in segs[rng[0]:rng[1]] for m in s]
    fr=[];last=None;foc=None
    def push():
      fr.append((foc,[dict(x) for x in inst]))
    for m in mv:
      if m[0]=='chain':foc=m[1];last=None;continue
      code,fc,fl,fs,tc,tl,ts,pos,re=m;r=int(re,16)
      x=find(code,fc,fl) if fl not in(1,) else None
      if x is None and fl in(1,64):x=new(code,fc,fl,0,False,10)
      assert x,(d['key'],m)
      if fl in(1,64) and x['i']==len(inst)-1:pass
      n[0]+=1;x['z']=n[0];x['pos']=pos;x['host']=None
      if tl&128:x['loc']=-1;x['host']='next'
      else:
        x.update(con=tc,loc=tl,seq=ts)
        if any(y['host']=='next' for y in inst):
          for y in inst:
            if y['host']=='next':y['host']=x['i']
        for y in inst:   # materials follow
          pass
      if not opp(code) and (tl==4 or foc is None):foc=code if tl==4 else (foc or code)
      if tl&128:last='x';continue
      if last=='x' or last==(r,tl):
        if last!='x':fr.pop()
      push();last=(r,tl)
    if d['key']=='Milacresy' and si==4:
      new(0,0,1,0,True);new(0,0,1,0,True);push()
      for y in inst[-2:]:y['loc']=2;n[0]+=1;y['z']=n[0]
      push()
    allf.append((cap,fr))
  # positions need all instances: those not yet there wait in the Deck or Extra Deck
  final=[dict(x) for x in inst];
  def full(sn):
    global_inst=sn+[dict(x,**orig[x['i']]) for x in final[len(sn):]]
    return global_inst
  orig={x['i']:dict(loc=1,con=0,seq=0,pos=10,host=None,z=0) for x in final}
  for x in final:
    if DB.type(x['code'])&duelsim.EXTRA_TYPES:orig[x['i']]['loc']=64
  def pl(sn):
    global inst
    s=full(sn);save=inst[:];inst[:]=s;r=[place(x) for x in inst];inst[:]=save;return r
  start=[dict(x) for x in final[:first]]
  # initial places of the hand and the opponent
  t=0;hs=[]
  for x in start:
    x['host']=None
    if x['i']<len(c['hand']):x.update(loc=2,con=0,pos=10,z=x['i']+1)
    else:
      x.update(con=1,z=x['i']+1)
      x['loc']=4 if d['key']=='Wiccanthrope' else 8;x['seq']=2 if d['key']=='Wiccanthrope' else x['i']-len(c['hand'])+1
  prev=pl(start);st0=prev;S=[]
  for cap,fr in allf:
    F=[]
    for foc,sn in fr:
      cur=pl(sn);F.append([foc%100 if foc else 0,{str(i):cur[i] for i in range(len(cur)) if cur[i]!=prev[i]}]);prev=cur
    S.append([cap,F])
  b=270000000+d['b']
  cards=[k for k in sorted(NAMES) if b<=k<b+99]
  out.append(dict(id=d['id'],name={'BuildRider':'Build Rider'}.get(d['key'],d['key']),line=d['line'],end=d['end'],fan=[b+k for k in d['fan']],
    cards=[[k,NAMES[k]] for k in cards],board=[x['code'] for x in final],start=st0,last=prev,steps=[s[0] for s in S],frames=[s[1] for s in S],from_=[NAMES[h] for h in c['hand']]))
  print(d['key'],len(final),'cards',[len(s[1]) for s in S])
open(sys.argv[2],'w').write('[\n'+',\n'.join(json.dumps(x,ensure_ascii=False,separators=(',',':')) for x in out)+'\n]\n')
