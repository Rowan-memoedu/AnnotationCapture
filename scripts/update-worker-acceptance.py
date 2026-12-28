import pathlib,tempfile,zipfile,json,hashlib,subprocess,os,uuid,time
base=pathlib.Path(os.environ.get('ANNOTATION_EVIDENCE','D:/Artifacts/AnnotationCapture/update-worker'))
base.mkdir(parents=True,exist_ok=True)
root=pathlib.Path(os.environ.get('ANNOTATION_UPDATE_TEST_ROOT','D:/Quarantine/AnnotationCapture'))/('update-worker-'+str(uuid.uuid4()));root.mkdir(parents=True)
worker=pathlib.Path(__file__).resolve().parent.parent/'src/main/update-worker.ps1'
ps=pathlib.Path(os.environ['SystemRoot'])/'System32/WindowsPowerShell/v1.0/powershell.exe'
sha=lambda b:hashlib.sha256(b).hexdigest()
checks=[]

def extension_repair_fixture():
    repair = worker.parents[2] / 'scripts' / 'repair-edge-extension.ps1'
    source_manifest = json.loads((worker.parents[2] / 'browser' / 'manifest.json').read_text(encoding='utf-8'))
    folder = root / 'extension-repair-manifest'
    app = folder / 'App'
    source = app / 'resources' / 'math-academy-extension'
    target = folder / 'unpacked-extension'
    profile = folder / 'browser-profile' / 'Default'
    for directory in (source, target, profile):
        directory.mkdir(parents=True)
    public_key = source_manifest['key']
    candidate = {
        'manifest.json': json.dumps({'version': '9.0.1', 'key': public_key}).encode(),
        'mathjax/LICENSE-MathJax': b'fixture license',
        'assets/chunk.min.js': b'fixture javascript',
    }
    for name, data in candidate.items():
        path = source / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (target / 'manifest.json').write_text(json.dumps({'version': '9.0.0', 'key': public_key}))
    (profile / 'Preferences').write_text(json.dumps({'extensions': {'settings': {
        'gdejildelbenfhefjohighebigmnmame': {'path': str(target), 'location': 4},
    }}}))
    prefix = 'resources/math-academy-extension/'
    entries = [{'path': prefix + name, 'sha256': sha(data)} for name, data in candidate.items()]
    def put_manifest(extra=None):
        (app / 'program-manifest.json').write_text(json.dumps({'files': entries + (extra or [])}))
    def invoke():
        return subprocess.run([str(ps), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                               '-File', str(repair), '-ApplicationRoot', str(app),
                               '-EdgeUserDataRoot', str(profile.parent)], capture_output=True, text=True, timeout=30)
    put_manifest()
    result = invoke()
    assert result.returncode == 0, (result.stdout, result.stderr)
    assert json.loads(result.stdout)['status'] == 'files-replaced'
    assert all((target / name).read_bytes() == data for name, data in candidate.items())
    again = invoke()
    assert again.returncode == 0 and json.loads(again.stdout)['status'] == 'current-files'
    for name in ('../outside', 'assets/chunk..js', 'assets/chunk.', 'assets//file.js'):
        put_manifest([{'path': prefix + name, 'sha256': sha(b'invalid')}])
        refused = invoke()
        assert refused.returncode != 0 and 'Invalid packaged extension manifest' in refused.stderr, name
        assert all((target / file).read_bytes() == data for file, data in candidate.items())
    checks.append({'name': 'extension-repair-license-and-unsafe-path-validation', 'passed': True})

extension_repair_fixture()

def fixture(case,change=None,wrong_profile=False,wrong_archive=False,launcher=None,updated_launcher=None,native_host=False):
 app=root/case/'App';data=app/'AnnotationCapture-data';txn=data/'Updates'/str(uuid.uuid4());txn.mkdir(parents=True)
 original=root/case/'Original 笔记' if wrong_profile else data
 identity=(os.environ.get('USERDOMAIN','')+'\\'+os.environ['USERNAME']).lower()
 (app/f'annotation-profile-{sha(identity.encode())[:24]}.json').write_text(json.dumps({'dataRoot':str(original)}))
 (data/'annotation-settings.json').write_text(json.dumps({'archiveRoot':str(data/'Archive'),'encryptedSession':'fixture'}))
 files={'AnnotationCapture.exe':launcher if launcher else b'MZ-test-fixture','resources/app.asar':b'old application','LICENSE':b'license'}
 if native_host:files['resources/MathAcademyHost.exe']=b'old host fixture'
 def manifest(version,values):return {'version':version,'files':[{'path':p,'size':len(b),'sha256':sha(b)} for p,b in values.items()]}
 for p,b in files.items():f=app/p;f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes(b)
 (app/'program-manifest.json').write_text(json.dumps(manifest('9.0.0',files)))
 values={**files,'resources/app.asar':b'new application'}
 if updated_launcher is not None:values['AnnotationCapture.exe']=updated_launcher
 if native_host:values['resources/MathAcademyHost.exe']=b'new host fixture'
 new=manifest('9.0.1',values)
 entries={**values,'program-manifest.json':json.dumps(new).encode()}
 if change:change(entries)
 z=txn/'update.zip'
 with zipfile.ZipFile(z,'w',compression=zipfile.ZIP_DEFLATED)as out:
  for p,b in entries.items():out.writestr(p,b)
 req={'version':'9.0.1','currentVersion':'9.0.0','appRoot':str(app),'dataRoot':str(data),'archiveRoot':str(data/('DifferentArchive' if wrong_archive else 'Archive')),'zip':str(z),'sha256':sha(z.read_bytes()),'parentPid':999999,'transaction':str(txn)}
 request=txn/'request.json';request.write_text(json.dumps(req))
 return app,txn,request
def run(mode,request):return subprocess.run([str(ps),'-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',str(worker),'-Mode',mode,'-RequestPath',str(request)],capture_output=True,text=True,timeout=45)
unbound=root/'Portable without registered profile'
unbound.mkdir()
result=subprocess.run([str(ps),'-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',str(worker),'-Mode','ResolveProfile','-ApplicationRoot',str(unbound)],capture_output=True,text=True,timeout=30)
assert result.returncode==0 and result.stdout.strip()=='null',(result.stdout,result.stderr)
checks.append({'name':'unbound-portable-profile-returns-json-null','passed':True})
for name,change,success in [
 ('valid',None,True),
 ('traversal',lambda e:e.update({'../outside.txt':b'bad'}),False),
 ('user-data',lambda e:e.update({'AnnotationCapture-data/config.json':b'bad'}),False),
 ('altered-payload',lambda e:e.update({'resources/app.asar':b'changed bytes'}),False),
 ('extra-program-file',lambda e:e.update({'unmanaged.dll':b'bad'}),False),
]:
 app,txn,request=fixture(name,change);old=sha((app/'resources/app.asar').read_bytes());result=run('Prepare',request)
 assert (result.returncode==0)==success,(name,result.stdout,result.stderr)
 assert sha((app/'resources/app.asar').read_bytes())==old
 checks.append({'name':name,'passed':True})
 if name=='valid':
  (app/'resources/app.asar').write_bytes(b'local change must be preserved')
  result=run('Apply',request);assert result.returncode!=0
  assert (app/'resources/app.asar').read_bytes()==b'local change must be preserved'
  assert not(txn/'worker-ready.json').exists()
  checks.append({'name':'modified-installation-refused-before-exit','passed':True})
for name,params,message in [
 ('wrong-profile',{'wrong_profile':True},'original installed data directory'),
 ('wrong-archive',{'wrong_archive':True},'Archive root differs'),
]:
 app,txn,request=fixture(name,**params)
 result=run('Prepare',request)
 assert result.returncode!=0 and message in result.stderr,(name,result.stdout,result.stderr)
 assert not(txn/'prepared.json').exists() and not(txn/'worker-ready.json').exists()
 checks.append({'name':name,'passed':True})
(root/'startup-fixture.cs').write_text(r'''
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;

internal static class StartupFixture {
    private static void Main(string[] args) {
        int index = Array.IndexOf(args, "--updateReceipt");
        if (index < 0) return;
        var request = args[index + 1];
        var transaction = Path.GetDirectoryName(request);
        var json = new JavaScriptSerializer();
        var update = json.DeserializeObject(File.ReadAllText(request)) as System.Collections.Generic.Dictionary<string,object>;
        var mode = File.ReadAllText(Path.Combine(transaction, "fixture-mode.txt")).Trim();
        var data = (string)update["dataRoot"];
        var archive = (string)update["archiveRoot"];
        if (mode == "settings") File.WriteAllText(Path.Combine(data, "config.json"), "{}");
        if (mode == "archive") File.WriteAllText(Path.Combine(archive, "added.txt"), "unexpected change");
        var ready = Path.Combine(transaction, "healthy.json");
        File.WriteAllText(ready + ".tmp", json.Serialize(new {
            version = update["version"], pid = Process.GetCurrentProcess().Id, dataRoot = data,
            archiveRoot = archive, loggedIn = mode != "login"
        }));
        File.Move(ready + ".tmp", ready);
        for (int i = 0; i < 300 && !File.Exists(Path.Combine(transaction, "receipt.json")); i++) Thread.Sleep(100);
    }
}
''',encoding='utf-8')
compiler=ps.parents[3]/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
launcher=root/'startup-fixture.exe'
subprocess.run([str(compiler),'/nologo','/r:System.Web.Extensions.dll',f'/out:{launcher}',str(root/'startup-fixture.cs')],check=True)
original_launcher=launcher.read_bytes()
updated_launcher=original_launcher+b'\nupdated executable fixture'
for mode in ('preserved','login','settings','archive'):
 app,txn,request=fixture('post-startup-'+mode,launcher=original_launcher,updated_launcher=updated_launcher)
 data=txn.parents[1]
 archive=data/'Archive'
 archive.mkdir()
 (archive/'existing.txt').write_text('preserve')
 (data/'config.json').write_text('{"setting":"fixture"}')
 (txn/'fixture-mode.txt').write_text(mode)
 prepared=run('Prepare',request)
 assert prepared.returncode==0,(mode,prepared.stdout,prepared.stderr)
 applied=run('Apply',request)
 receipt=json.loads((txn/'receipt.json').read_bytes())
 assert (applied.returncode==0)==(mode=='preserved'),(mode,applied.stdout,applied.stderr)
 if mode=='preserved':
  assert receipt['status']=='installed' and receipt['profileVerified'] and receipt['loginPreserved']
  assert (app/'AnnotationCapture.exe').read_bytes()==updated_launcher
 else:
  assert receipt['status']=='rolled-back' and (app/'resources/app.asar').read_bytes()==b'old application'
  assert (app/'AnnotationCapture.exe').read_bytes()==original_launcher
 assert (archive/'existing.txt').read_text()=='preserve'
 checks.append({'name':'post-startup-'+mode,'passed':True})

for release_lock in (True,False):
 mode='browser-host-released' if release_lock else 'browser-host-still-locked'
 app,txn,request=fixture(mode,launcher=original_launcher,updated_launcher=updated_launcher,native_host=True)
 host=app/'resources/MathAcademyHost.exe'
 (txn/'fixture-mode.txt').write_text('preserved')
 prepared=run('Prepare',request)
 assert prepared.returncode==0,(mode,prepared.stdout,prepared.stderr)
 lock_ready=txn/'lock-ready.txt'
 with subprocess.Popen([str(ps),'-NoLogo','-NoProfile','-NonInteractive','-Command',r'''
  $ErrorActionPreference='Stop'
  $file=[IO.File]::Open($env:ANNOTATION_TEST_LOCK_TARGET,'Open','Read','Read')
  try {
    [IO.File]::WriteAllText($env:ANNOTATION_TEST_LOCK_READY,'ready')
    if($env:ANNOTATION_TEST_LOCK_RELEASE -eq 'True') {
      while(!(Test-Path -LiteralPath $env:ANNOTATION_TEST_WORKER_READY)){Start-Sleep -Milliseconds 50}
      Start-Sleep -Milliseconds 1800
    } else { Start-Sleep -Seconds 65 }
  } finally { $file.Dispose() }
 '''],env={**os.environ,'ANNOTATION_TEST_LOCK_TARGET':str(host),'ANNOTATION_TEST_LOCK_READY':str(lock_ready),
           'ANNOTATION_TEST_WORKER_READY':str(txn/'worker-ready.json'),'ANNOTATION_TEST_LOCK_RELEASE':str(release_lock)},
      stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True) as lock:
  try:
   deadline=time.monotonic()+10
   while not lock_ready.exists() and time.monotonic()<deadline and lock.poll() is None:time.sleep(.05)
   assert lock_ready.exists(),mode
   applied=run('Apply',request)
  finally:
   if lock.poll() is None:lock.terminate()
  receipt=json.loads((txn/'receipt.json').read_bytes())
  assert (applied.returncode==0)==release_lock,(mode,applied.stdout,applied.stderr,receipt)
  assert receipt['status']==('installed' if release_lock else 'rolled-back'),receipt
  assert host.read_bytes()==(b'new host fixture' if release_lock else b'old host fixture')
  assert (app/'resources/app.asar').read_bytes()==(b'new application' if release_lock else b'old application')
  checks.append({'name':mode,'passed':True})

(base/'report.json').write_text(json.dumps({'passed':True,'checks':checks,'root':str(root)},indent=2))
print('UPDATE_WORKER_ACCEPTANCE_PASSED',json.dumps(checks))
