'use strict';
// 服务器上的危险命令（2026-12-22 用户选「每个项目首次问，之后只问危险的」）。risks(command) 说这条命令为什么要先问人；空数组 = 直接跑。
// 只看写在命令里的字：藏在脚本文件、变量或编码里的认不出来（对用户也是这么说的）。拿不准时宁可多问一次。
// secretPath(path): 账号和密钥一类的文件，任何读法都不给。

const WORK = 'super-agent-work';   // each project's own place under the machine's folder

const at = '(?:^|[\\s;&|(){}`"\'/\\\\=])';          // where a program's name may begin
const word = (names, tail = '(?=$|[\\s;&|(){}`"\'])') => new RegExp(at + '(?:' + names + ')' + tail, 'i');
// words that are also plain arguments count only where a command begins
const first = names => new RegExp('(?:^|[;&|(){}`"\'\\n])\\s*(?:\\S*/)?(?:' + names + ')(?=$|[\\s;&|)`"\'])', 'i');
const RULES = [
  ['删除文件', word('rm|rmdir|unlink|shred|srm|del|erase|rd|Remove-Item|ri')],
  ['删除文件', /\bfind\b[^|;&]*\s-(?:delete|exec(?:dir)?\s+(?:\S*\/)?rm\b)|\bxargs\b[^|;&]*\brm\b|\brsync\b[^|;&]*\s--(?:delete|remove-source)|\bmv\b[^|;&]*\s\/dev\/null/i],
  ['删除文件', /\b(?:rmtree|os\.(?:remove|unlink|rmdir|removedirs)|\.unlink\(|fs\.(?:rm|unlink|rmdir)\w*|File\.delete)/],
  ['清空或盖掉文件', /\btruncate\b|(?:^|[;&|]\s*):?\s*>(?![>&])\s*[\w./~]/],
  ['用管理员身份', word('sudo|su|doas|pkexec|runas')],
  ['关机或重启', word('shutdown|reboot|poweroff|halt|Stop-Computer|Restart-Computer')],
  ['关机或重启', first('init')],
  ['动系统服务或定时任务', word('systemctl|crontab|launchctl|schtasks|update-rc\\.d')],
  ['动系统服务或定时任务', first('service|sc|at')],
  ['停掉别的程序', word('kill|pkill|killall|taskkill|Stop-Process|scancel|fuser')],
  ['停掉别的程序', /\b(?:tmux\s+kill|screen\b[^|;&]*\bquit\b|docker\s+(?:compose\s+)?(?:rm|rmi|stop|kill|down|prune|system)\b|docker\s+\w+\s+(?:rm|prune)\b|podman\s+(?:rm|rmi|stop|kill)\b)/i],
  ['动磁盘', word('mkfs(?:\\.\\w+)?|fdisk|parted|diskpart|wipefs|umount|swapoff|lvremove')],
  ['动磁盘', first('mount|dd')],
  ['动磁盘', /\bformat\s+[A-Za-z]:/i],
  ['改账号、密码或防火墙', word('passwd|useradd|userdel|usermod|groupadd|chpasswd|visudo|iptables|ufw|netsh|firewall-cmd|setfacl|chown|icacls|takeown')],
  ['改账号、密码或防火墙', first('reg')],
  ['改文件权限', /\bchmod\b[^|;&]*(?:\s-\w*R|\s0?777|\s\/)/],
  ['推送或丢掉代码改动', /\bgit\b[^|;&]*\b(?:clean|push|reset\s+--hard|checkout\s+(?:--|\.)|restore|branch\s+-D|stash\s+(?:drop|clear)|filter-\w+)/],
  ['从网上下载后直接执行', /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^;&]*\|\s*(?:\S*\/)?(?:sh|bash|zsh|python\d?|perl|iex|sudo)\b|\b(?:ba|z)?sh\b[^;&|]*<\(\s*(?:curl|wget)|\b(?:source|eval)\b[^;&|]*\b(?:curl|wget)\b/i],
  ['看不出真正要跑什么', /\bbase64\b[^;&]*\|\s*(?:sh|bash|python\d?)\b|\s-(?:enc|encodedcommand)\b|\bxxd\s+-r\b/i],
  ['看不出真正要跑什么', first('eval')],
  ['连到别的机器或把东西传出去', word('ssh|scp|sftp|rsync|nc|ncat|netcat|telnet|ftp|rclone|ssh-copy-id')],
  ['连到别的机器或把东西传出去', /\bcurl\b[^|;&]*\s(?:-T|--upload-file|-F|--form|-d|--data\S*|-X\s*(?:POST|PUT|DELETE))\b/i],
  ['安装到整个系统', word('apt|apt-get|yum|dnf|pacman|snap|brew|apk|zypper', '\\s+(?:-\\S+\\s+)*(?:install|remove|purge|upgrade|dist-upgrade|autoremove|-S|-R)')],
];

const SECRET = /(?:^|[\/\\\s"'=:~])(?:\.(?:ssh|aws|gnupg|kube|azure|gcloud)(?:[\/\\\s"']|$)|\.env(?:\.[\w-]+)?(?=$|[\s"';|&])|\.(?:npmrc|pypirc|netrc|git-credentials|bash_history|zsh_history)\b|id_(?:rsa|dsa|ecdsa|ed25519)|etc[\/\\](?:g?shadow|sudoers)|[^\s\/\\"']*(?:credential|secret)[^\s\/\\"']*|[^\s\/\\"']+\.(?:pem|key|p12|pfx|keystore|jks)\b|\.(?:docker[\/\\]config\.json|huggingface[\/\\]\S*token|cache[\/\\]huggingface[\/\\]token))/i;
const secretPath = p => SECRET.test(' ' + String(p));

// Files a command changes by name: the arguments of the usual writing programs, and what `>` points at.
const WRITERS = /(?:^|[\s;&|(])(?:cp|mv|tee|touch|mkdir|ln|install|unzip|sed\s+-i\S*|tar|copy|move|xcopy|robocopy|New-Item|Set-Content|Out-File|Copy-Item|Move-Item)\s+([^;&|]*)/gi;
const HARMLESS = /^\/dev\/(?:null|stdout|stderr)$|^\/tmp\/|^&\d$/;
function outside(target, home) {
  const t = target.replace(/^["']|["']$/g, '').replace(/\\/g, '/');
  if (!t || HARMLESS.test(t)) return false;
  if (/(?:^|\/)\.\.(?:\/|$)/.test(t)) return true;
  if (/^(?:~|\$\{?(?!SUPER_AGENT_WORK\b)\w+|%(?!SUPER_AGENT_WORK%)\w+%)/i.test(t)) return true;
  if (!/^(?:\/|[A-Za-z]:)/.test(t)) return false;
  const base = String(home || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return !(base && (t === base || t.startsWith(base + '/')));
}
function writesOutside(command, home) {
  // gone somewhere else first: what is written there by a bare name is outside too
  const away = [...command.matchAll(/(?:^|[\s;&|(])(?:cd|pushd)\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g)].some(m => outside(m[1], home));
  WRITERS.lastIndex = 0;
  if (away && (/[^>&\d=-]>{1,2}\s*[\w."']/.test(command) || WRITERS.test(command) || /\bgit\s+(?:commit|checkout|merge|pull|apply)\b/.test(command))) return true;
  for (const m of command.matchAll(/(?:^|[^>&\d=-])\d?>{1,2}\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)/g)) if (outside(m[1], home)) return true;
  for (const m of command.matchAll(WRITERS)) {
    const program = m[0].trim().split(/\s+/)[0].toLowerCase();
    const args = (m[1].match(/"[^"]*"|'[^']*'|\S+/g) || []).filter(a => !a.startsWith('-') || a === '-C');
    if (['cp', 'copy', 'copy-item', 'ln', 'install', 'xcopy', 'robocopy'].includes(program)) { if (args.length && outside(args.at(-1), home)) return true; continue; }   // reading from elsewhere is fine
    if (program === 'tar') { const c = args.indexOf('-C'); if (/^\s*-?-?\w*x|--extract/.test(m[1]) && c >= 0 && outside(args[c + 1] || '', home)) return true; continue; }
    if (program === 'unzip') { const d = m[1].match(/-d\s*(\S+)/); if (d && outside(d[1], home)) return true; continue; }
    if (args.some(a => outside(a, home))) return true;
  }
  return false;
}

// home: the folder this piece of work has on the server.
function risks(command, { home = '' } = {}) {
  const raw = String(command || '');
  // r'm' and r\m are rm to a shell; \ stays a path separator in the text as written
  const joined = raw.replace(/(\w)(?:''|"")(?=\w)/g, '$1').replace(/(\w)\\(?=\w)/g, '$1').replace(/(\w)'(\w+)'/g, '$1$2').replace(/(\w)"(\w+)"/g, '$1$2').replace(/'(\w+)'(\w)/g, '$1$2').replace(/\$\{?IFS\}?/g, ' ');
  const out = new Set();
  for (const text of raw === joined ? [raw] : [raw, joined]) {
    const plain = text.replace(/\s--rm\b/g, ' ');   // docker run --rm
    for (const [why, re] of RULES) if (re.test(plain)) out.add(why);
    if (secretPath(text)) out.add('碰账号或密钥文件');
    if (writesOutside(text, home)) out.add('改这个项目以外的文件');
  }
  return [...out];
}

// A run that would outlive its connection belongs in the background tool, where the app can follow it.
const DETACHED = /(?:^|[\s;&|(])(?:nohup|setsid|disown|screen|tmux|sbatch|start\s+\/b|Start-Process|Start-Job)(?=$|[\s;&|)])|(?<![&>|])&\s*(?:$|[;)\n]|(?:echo|disown|sleep)\b)/i;
const detached = command => DETACHED.test(String(command || ''));

module.exports = { WORK, risks, secretPath, detached };
