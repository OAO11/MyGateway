import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

export function validateReleaseVersion({tag,version,lockVersion,rootVersion}) {
 if (!/^v\d+\.\d+\.\d+$/.test(tag || '')) throw new Error('Release tag must be vMAJOR.MINOR.PATCH, for example v0.3.7');
 if (tag !== `v${version}` || version !== lockVersion || version !== rootVersion) {
  throw new Error('Release tag, package.json and package-lock.json versions must match');
 }
 return version;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
 const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'));
 const tag=process.env.RELEASE_TAG;
 validateReleaseVersion({tag,version:pkg.version,lockVersion:lock.version,rootVersion:lock.packages[''].version});
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8',windowsHide:true}).trim();
 const head=git('rev-parse','HEAD');
 const tagged=git('rev-parse','--verify',`refs/tags/${tag}^{commit}`);
 if (head !== tagged) throw new Error('Checked-out commit differs from the release tag');
 console.log(`Release version verified: ${tag} at ${head}`);
}
