export async function api<T=any>(path:string,options:RequestInit={}):Promise<T>{
 const headers:Record<string,string>={};if(options.body&&!(options.body instanceof FormData))headers['Content-Type']='application/json';
 const r=await fetch('/api'+path,{...options,headers:{...headers,...options.headers}});
 if(!r.ok){let body;try{body=await r.json()}catch{body={detail:r.statusText}};const first=Array.isArray(body.detail)?body.detail[0]:null;
 const detail=first?.loc?.[1]==='object_types'
   ? (first.type==='value_error'?first.msg.replace(/^Value error, /,''):'Check your object types, attribute names, options and conditions. Each needs a valid value.')
   : typeof body.detail==='string'?body.detail:JSON.stringify(body.detail);
 const e=new Error(detail);(e as any).status=r.status;throw e;}
 return r.json();
}
export const post=<T=any>(path:string,body:any={})=>api<T>(path,{method:'POST',body:JSON.stringify(body)});
