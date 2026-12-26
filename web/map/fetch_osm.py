"""Download OpenStreetMap data for the Prater area in small tiles (API limit).
Run: python3 fetch_osm.py  -> writes osm/t_*.osm (about 220 MB, not committed).
Data (c) OpenStreetMap contributors, ODbL. Be gentle with the API: one request per second."""
import os
os.makedirs("osm", exist_ok=True); os.chdir("osm")
import urllib.request, time, os, sys
lon0,lon1,lat0,lat1=16.380,16.450,48.183,48.228
step=0.01
x=lon0
i=0
while x<lon1-1e-9:
    y=lat0
    while y<lat1-1e-9:
        fn=f"t_{x:.3f}_{y:.3f}.osm"
        if not os.path.exists(fn) or os.path.getsize(fn)<200:
            url=f"https://api.openstreetmap.org/api/0.6/map?bbox={x:.3f},{y:.3f},{min(x+step,lon1):.3f},{min(y+step,lat1):.3f}"
            req=urllib.request.Request(url,headers={"User-Agent":"windschatten-map-build/1.0"})
            try:
                d=urllib.request.urlopen(req,timeout=90).read()
                open(fn,"wb").write(d); print(fn,len(d),flush=True)
            except Exception as e: print(fn,"ERR",e,flush=True)
            time.sleep(1)
        y+=step
    x+=step
