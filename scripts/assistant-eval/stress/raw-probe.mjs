const base='http://127.0.0.1:18160'
const l=await fetch(base+'/api/team/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'ceo@example.test',password:process.env.STRESS_PASSWORD})})
const c=l.headers.get('set-cookie').split(';')[0]
const r=await fetch(base+'/api/team/assistant',{method:'POST',headers:{'Content-Type':'application/json',Cookie:c,Origin:'http://localhost:15174'},body:JSON.stringify({question:process.argv[2],references:[]})})
const d=await r.json(); console.log(Object.keys(d).join(','), '| sources' in d, Array.isArray(d.sources)); console.log(JSON.stringify(d).slice(0,600))
