import openpyxl, math, json, sys
DL=sys.argv[1]; OUT=sys.argv[2]
def d(a,b,c,e):
    k=math.pi/180; return 6371000*2*math.asin(math.sqrt(math.sin((c-a)*k/2)**2+math.cos(a*k)*math.cos(c*k)*math.sin((e-b)*k/2)**2))
DOOR=(37.47238,126.90082)
stops={}
ws=openpyxl.load_workbook(DL+'/stops.xlsx',read_only=True).active
for r in ws.iter_rows(min_row=2,values_only=True):
    try: stops[str(r[1])]=(r[2],float(r[4]),float(r[3]),r[5])
    except: pass
KNOWN={'18002':'문성초등학교 가운데 승강장','18001':'문성초등학교 북쪽 승강장','18600':'문성초 마을버스 정류장(큰길 서쪽)','18146':'독산고개(큰길 서쪽)','18149':'남문시장·청춘빌딩','18228':'별빛남문시장','18229':'별빛남문시장'}
targets={a:(KNOWN[a],)+stops[a][1:] for a in KNOWN if a in stops}
ws=openpyxl.load_workbook(DL+'/routes.xlsx',read_only=True).active
from collections import defaultdict
R=defaultdict(list)
for r in ws.iter_rows(min_row=2,values_only=True): R[r[1]].append((r[2],str(r[4]),r[5]))
out={}
for rn,rs in R.items():
    rs.sort(); ids=[x[1] for x in rs]
    for i,a in enumerate(ids):
        if a in targets or a not in stops: continue
        s=stops[a]
        if d(DOOR[0],DOOR[1],s[1],s[2])>6000: continue
        for j in range(i+1,min(i+21,len(ids))):
            if ids[j] in targets:
                t=targets[ids[j]]
                e=out.setdefault(a,{'n':s[0],'la':round(s[1],6),'lo':round(s[2],6),'nx':rs[i+1][2] if i+1<len(rs) else '','b':{}})
                prev=e['b'].get(rn)
                if not prev or prev[0]>j-i: e['b'][rn]=[j-i,t[0],round(d(DOOR[0],DOOR[1],t[1],t[2]))]
                break
for a,e in out.items(): e['b']=sorted([[k]+v for k,v in e['b'].items()],key=lambda x:(x[1],x[0]))
json.dump({'source':'서울시 버스노선별정류소정보 OA-1095(20260902)·버스정류소위치정보 OA-15067(20260902)로 계산. 앱이 걸어서 안내할 수 있는 사무실 주변 정류장(문성초·독산고개·남문시장·별빛남문시장)까지 20정거장 이내','targets':{a:[v[0],round(d(DOOR[0],DOOR[1],v[1],v[2]))] for a,v in targets.items()},'stops':out},open(OUT,'w',encoding='utf-8'),ensure_ascii=False,separators=(',',':'))
print('targets',{a:v[0] for a,v in targets.items()}); print('origin stops',len(out))
for a in ('21114','21002','17013','21106'):
    print(a,out.get(a))
