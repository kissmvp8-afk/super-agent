'use strict';
// The same project coordinator card on desktop and phone. The server owns its version, readiness and confirmation.
window.ProjectCard = (() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const rows = [['who','给谁用'],['core','第一版先做'],['skip','先不做'],['success','怎么算成功'],['sources','资料线索'],['floors','楼层'],['directions','研究方向'],['experts','专家']];
  function html(c, {disabled = false, computerOnly = false} = {}) {
    if (!c || c.kind !== 'project') return '';
    const grown = c.status === 'grown';
    const fields = rows.filter(([key]) => c.seed?.[key]).map(([key,label]) => '<dt>'+label+'</dt><dd>'+esc(c.seed[key])+'</dd>').join('');
    const action = c.ready ? 'confirm' : !c.prepared ? 'prepare' : null;
    const button = (action, label, version = c.version) => '<button type="button" class="primary small" data-project-intake="'+esc(c.id)+'" data-version="'+version+'" data-intake-action="'+action+'"'+(disabled?' disabled':'')+'>'+label+'</button>';
    const redirect = c.redirect;
    const decision = redirect && !redirect.choice ? '<p>'+esc(redirect.reason)+' · 旧项目：「'+esc(redirect.name)+'」</p>'
      +button('transfer','转到旧项目')+' '+button('stay','继续新建') : redirect?.choice === 'transfer'
        ? '<p>已转到「'+esc(redirect.name)+'」，这个新项目收进左栏的「已移除」。</p>'+button('transfer','打开旧项目',redirect.version) : '';
    return '<section class="seed seed-card project-intake" aria-label="项目总管的项目卡"><div class="sh seed-head"><b class="seed-name">'+esc(c.title)+'</b>'
      +'<span class="seed-tag">'+(grown ? '已交给规划' : '项目卡')+'</span></div><dl class="seed-rows">'+fields+'</dl>'
      +(c.missing.length && !grown ? '<p class="note">还待明确：'+esc(c.missing.join('、'))+'。直接在下面接着聊就行。</p>' : '')
      +decision
      +(!decision && action && !grown ? '<button type="button" class="primary small" data-project-intake="'+esc(c.id)+'" data-version="'+c.version+'" data-intake-action="'+action+'"'+(disabled || computerOnly?' disabled':'')+'>'+(action==='prepare'?'请项目总管继续整理':esc(c.action))+'</button>' : '')
      +(computerOnly && !grown ? '<p class="note">请在电脑上确认，或先开启手机的开工权限。</p>' : '')
      +(c.status === 'open' && c.missing.length ? '<p class="intake-pending">尚未交给规划（还差 '+c.missing.length+' 项）</p>' : '')+'</section>';
  }
  return { html };
})();
