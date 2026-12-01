'use strict';

function checkedOptions(titles, quote, terms = titles) {
  return titles.map((option, index) => ({ option, term:terms[index], source:'S1', quote, reason:'按资料记录的工况比较' }));
}

module.exports = { checkedOptions };
