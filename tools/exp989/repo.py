import http.server,sys,time
code,times=int(sys.argv[1]),int(sys.argv[2]); n=0; t0=time.time()
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s):
        global n
        if 'kotlinx-coroutines-core' in s.path and n<times:
            n+=1; print(f'{time.time()-t0:.0f}s {code} {s.path}',flush=True); s.send_response(code); s.end_headers(); return
        s.send_response(302); s.send_header('Location','https://repo.maven.apache.org/maven2'+s.path); s.end_headers()
    do_HEAD=do_GET
    def log_message(s,*a): pass
http.server.ThreadingHTTPServer(('127.0.0.1',8765),H).serve_forever()
