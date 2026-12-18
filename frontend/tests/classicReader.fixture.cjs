// Loopback-only actual ClassicReader and styles; synthetic accounts and failure controls.
// This test uses generated text with public bibliographic metadata.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const webpack = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const root = path.resolve(__dirname, '..');
const output = process.env.CLASSIC_READER_FIXTURE_OUTPUT || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sahilo-reader-'));
fs.mkdirSync(path.join(output, 'inputs'), { recursive: true });
const write = (name, source) => { const file = path.join(output, 'inputs', name); fs.writeFileSync(file, source); return file; };
(async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    const access = write('access.js', `exports.peekWorkspaceAccess = () => ({accountId: localStorage.getItem('streamio-account')});`);
    const entry = write('entry.js', `const React=require('react'); const {createRoot}=require('react-dom/client');
const ClassicReader=require(${JSON.stringify(path.join(root, 'src/routes/Books/ClassicReader.js'))});
const styles=require(${JSON.stringify(path.join(root, 'src/routes/Books/Books.less'))});
const book=${JSON.stringify(book)}; const A='a'.repeat(64), B='b'.repeat(64);
const nativeFetch=window.fetch.bind(window), nativeFullscreen=Element.prototype.requestFullscreen;
let delay=0, fail=false, fullscreenError='';
if(nativeFullscreen) Element.prototype.requestFullscreen=function(){return nativeFullscreen.call(this).catch(e=>{fullscreenError=e.message;throw e;});};
window.fetch=async (...args)=>{await new Promise(r=>setTimeout(r,delay)); if(fail){fail=false;return new Response('failure',{status:503});} return nativeFetch(...args);};
function App(){ const [owner,setOwner]=React.useState(A),[open,setOpen]=React.useState(false),[audit,setAudit]=React.useState(''),[api,setApi]=React.useState('native');
const expired=React.useCallback(()=>setOpen(false),[]), close=React.useCallback(()=>setOpen(false),[]);
const mount=()=>{localStorage.setItem('streamio-account',owner);setOpen(true);};
const inspect=()=>{const pane=document.querySelector('[aria-label="Read The Republic"]');const frame=pane?.closest('section');const outer=document.querySelector('main');setAudit(JSON.stringify({owner:owner===A?'A':'B',outerScroll:outer.scrollTop,outerHeight:outer.scrollHeight,textScroll:pane?.scrollTop,paneTop:pane?.getBoundingClientRect().top,paneHeight:pane?.clientHeight,fullscreen:!!document.fullscreenElement,fullscreenEnabled:document.fullscreenEnabled,fullscreenApi:typeof Element.prototype.requestFullscreen,fullscreenError,active:document.activeElement?.textContent?.slice(0,30),bookmarks:localStorage.getItem('streamio-classics-progress-v1'),preferences:localStorage.getItem('streamio-reader-preferences-v1:'+owner)},null,2));};
return <><aside style={{padding:12,background:'#242132'}}><strong>Local reader QA</strong>{' '}
<button onClick={mount}>Open Republic</button><button onClick={()=>{const next=owner===A?B:A;localStorage.setItem('streamio-account',next);setOwner(next);setOpen(false);}}>Switch account</button>
<label>Request delay<select onChange={e=>{delay=Number(e.target.value)}}><option value="0">None</option><option value="1800">1.8 seconds</option></select></label>
<button onClick={()=>{fail=true;}}>Fail next request</button>
<label>Fullscreen API<select value={api} onChange={e=>{setApi(e.target.value);Element.prototype.requestFullscreen=e.target.value==='native'?nativeFullscreen:e.target.value==='missing'?undefined:()=>Promise.reject(Error('Fixture denied'));}}><option value="native">Native</option><option value="missing">Unsupported</option><option value="denied">Denied</option></select></label>
<button onClick={()=>{const pane=document.querySelector('[aria-label="Read The Republic"]');if(pane){pane.scrollTop=400;pane.dispatchEvent(new Event('scroll'));pane.closest('main').scrollTop=280;}}}>Set reading position</button><button onClick={inspect}>Inspect reader</button><details><summary>Audit</summary><output><pre style={{whiteSpace:'pre-wrap',fontSize:12}}>{audit}</pre></output></details></aside>
<main className={styles.books} style={{height:'calc(100vh - 150px)'}}><div style={{height:280}}><h1>Books</h1><p>Fixture header above reading area</p></div>{open&&<ClassicReader key={owner} book={book} identity={owner} onClose={close} onSessionExpired={expired}/>}</main></>}
createRoot(document.getElementById('root')).render(<App/>);`);
    await new Promise((resolve, reject) => {
        const compiler = webpack({ mode:'development', context:root, devtool:false, entry, output:{path:output,filename:'fixture.js'},
            resolve:{extensions:['.js','.json'],modules:[path.join(root,'node_modules'),'node_modules'],alias:{[path.join(root,'src/common/workspaceAccessRequest.js')]:access}},
            resolveLoader:{modules:[path.join(root,'node_modules')]}, module:{rules:[
                {test:/\.js$/,exclude:/node_modules/,use:{loader:'babel-loader',options:{configFile:false,babelrc:false,presets:[require.resolve('@babel/preset-react')]}}},
                {test:/\.less$/,use:[{loader:MiniCssExtractPlugin.loader,options:{esModule:false}},{loader:'css-loader',options:{esModule:false,modules:{localIdentName:'[name]__[local]'}}},{loader:'less-loader'}]},
            ]},plugins:[new MiniCssExtractPlugin({filename:'fixture.css'})],optimization:{minimize:false},performance:false},(error,stats)=>{compiler.close(()=>{});if (error||stats.hasErrors()) reject(error||Error(stats.toString({all:false,errors:true}))); else resolve();});
    });
    const server=http.createServer((req,res)=>{
        if(req.headers.host!==`127.0.0.1:${server.address().port}`||req.method!=='GET'){res.writeHead(403).end();return;}
        res.setHeader('Cache-Control','no-store');const url=new URL(req.url,'http://127.0.0.1');
        if(url.pathname===book.readUrl){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(reader.text(book.id,url.searchParams.get('page'))));return;}
        if(['/fixture.js','/fixture.css'].includes(url.pathname)){res.setHeader('Content-Type',url.pathname.endsWith('js')?'text/javascript':'text/css');fs.createReadStream(path.join(output,url.pathname.slice(1))).pipe(res);return;}
        if(url.pathname!=='/'){res.writeHead(404).end();return;}
        res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Classic reader acceptance</title><link rel="stylesheet" href="/fixture.css"><style>html,body{margin:0;overflow:hidden;background:#101018;color:#fff;font:16px system-ui}button,select{min-height:44px}aside button,aside label{margin:4px}#root{height:100vh}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
    });
    server.listen(Number(process.env.PORT)||18176,'127.0.0.1',()=>console.log('Reader fixture http://127.0.0.1:'+server.address().port));
    const close=()=>{server.closeAllConnections();server.close();};process.once('SIGTERM',close);process.once('SIGINT',close);
})().catch(error=>{console.error(error);process.exitCode=1;});
