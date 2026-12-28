'use strict';

// Shell cases for the offline Claude/Codex executables, after the test CLI reads stdin.
function panelFixture(scenario) {
  const agree = {items:[{point:'验收办法', stance:'agree', reason:'每项都有可检查的标准', topic:'detail'}]};
  const disagree = {items:[{point:'按统一协议保存条目', stance:'disagree', reason:'统一协议才能比较结果', topic:'protocol',
    amendment:{path:['goal'], value:'用统一协议保存条目'}}]};
  const style = {items:[{point:'模块 2：按月看总数', stance:'disagree', reason:'“页面要美观好用”没法检查', topic:'detail',
    amendment:{path:['modules',1,'criteria',1,'text'],value:'总数用大号字显示在最上面'}}]};
  const marker = scenario === 'ledger' ? '"text":"页面要美观好用"' : 'POST /items';
  const reply = decision => JSON.stringify({replies:[{n:1, reply:decision, replyReason:decision === 'adopt' ? '已核对' : '原方法能保留旧项目的数据'}]});
  const response = (normal, split) => scenario
    ? "case \"$input\" in *'本次细化分区：'*) echo '" + normal + "' ;; *'" + marker + "'*) echo '" + split + "' ;; *) echo '" + normal + "' ;; esac"
    : "echo '" + normal + "'";
  // 「他真的是在让软件现在这么做吗」 (heard-first.js): the sentences of these tests that sound like a command are meant as one
  return 'case "$input" in\n*"，只回复 do；"*) echo do; exit 0 ;;\n*PANEL_CRITIC_JSON*) ' + response(JSON.stringify(agree),JSON.stringify(scenario === 'ledger' ? style : disagree)) + '; exit 0 ;;\n'
    + '*PANEL_REPLY_JSON*) ' + response(reply('adopt'),reply('reject')) + '; exit 0 ;;\nesac';
}

module.exports = {panelFixture};
