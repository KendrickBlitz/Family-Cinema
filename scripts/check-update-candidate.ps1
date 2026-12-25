[CmdletBinding()]
param([Parameter(Mandatory)][string]$PreviousPatch)
# Use only built client files, disposable Ed25519 keys and temporary profiles.
$ErrorActionPreference='Stop'
$previous=(Resolve-Path -LiteralPath $PreviousPatch).Path
$repo=Split-Path $PSScriptRoot -Parent
$key=Join-Path ([IO.Path]::GetTempPath()) ('syncstage-qa-'+[guid]::NewGuid().ToString('N')+'.pem')
$oldPrevious=$env:SYNCSTAGE_TEST_PREVIOUS_PATCH_ZIP
$oldCandidate=$env:SYNCSTAGE_TEST_PATCH_ZIP
Push-Location -LiteralPath $repo
try {
    & node -e "require('node:fs').writeFileSync(process.argv[1],require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx'})" $key
    if ($LASTEXITCODE) { throw 'Cannot create temporary test key.' }
    $candidate=& "$PSScriptRoot/publish-update.ps1" -PrivateKeyPath $key -SkipBuild -DryRun -CandidateOnly -PassThru
    $ticket=Join-Path (Split-Path -Parent $candidate.Manifest) 'ticket.json'
    @'
const fs=require('node:fs'),assert=require('node:assert/strict');
const {createHash,createPublicKey,createPrivateKey}=require('node:crypto');
const {Rollout}=require('./server/dist/rollout.js');
const [key,file,archive]=process.argv.slice(2);
const ticket=JSON.parse(fs.readFileSync(file,'utf8'));
const zip=fs.readFileSync(archive);
assert.equal(zip.length,ticket.patch.size);
assert.equal(createHash('sha256').update(zip).digest('hex'),ticket.patch.sha256);
const service=new Rollout(':memory:',createPublicKey(createPrivateKey(fs.readFileSync(key))));
const change=(channel,action,percent)=>service.change({channel,action,percent,ticket,revision:service.lane(channel).revision});
try {
  for(const channel of ['preview','pilot','stable']){
    change(channel,'stage');
    for(const p of [5,20,50,100])change(channel,'publish',p);
  }
  const lanes=change('stable','pauseAll').channels;
  assert(lanes.every(c=>c.paused&&c.target.patch.sha256===ticket.patch.sha256));
  for(const c of lanes)change(c.channel,'publish',100);
  console.log('QA candidate verified, paused and resumed',ticket.patch.sha256);
} finally {service.close()}
'@ | & node - $key $ticket $candidate.Patch
    if ($LASTEXITCODE) { throw 'Candidate verification failed.' }
    $env:SYNCSTAGE_TEST_PREVIOUS_PATCH_ZIP=$previous
    $env:SYNCSTAGE_TEST_PATCH_ZIP=$candidate.Patch
    Push-Location desktop
    try {
        & cargo test --locked --bin SyncStage3D regular_patch_preserves_components_and_device_grant
        if ($LASTEXITCODE) { throw 'Upgrade rehearsal failed.' }
    } finally { Pop-Location }
} finally {
    $env:SYNCSTAGE_TEST_PREVIOUS_PATCH_ZIP=$oldPrevious
    $env:SYNCSTAGE_TEST_PATCH_ZIP=$oldCandidate
    [IO.File]::Delete($key)
    Pop-Location
}
