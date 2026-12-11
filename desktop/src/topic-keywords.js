'use strict';
// When no AI gave usable search terms, turn any topic's title or description into a few public English queries, with no
// model call. A shared bilingual glossary (who / what / task / method / data / extra) translates the Chinese or English words
// it knows and adds the usual synonyms (e.g. 疲劳 of a person → drowsiness, of a material → fatigue); plain lowercase words of
// an English topic are kept as they are. Only glossary terms and those plain words leave the computer: internal code names,
// paths, links, mail addresses and the raw sentence never go to a public index.
// No glossary knows every word (2026-12-09: 「新能源车刹车能量回收推荐方案调研」 became "recommendation market analysis"). So
// an English query is only kept when it names what is studied (a who / what term, or a plain word of an English topic), and
// when a Chinese topic still has words the glossary does not know, its own Chinese key words (fillers and private names
// taken out) are searched too, so the subject is never dropped for a generic one.

// [match, english, role, options]. `human`: the word to use when the topic is about people (and the plain one becomes the
// alternative); `alt`: a synonym for the second query; `related` / `humanRelated`: a neighbouring term people search
// together with it; `data`: the topic wants a dataset.
const G = (re, en, role, opts = {}) => ({ re, en, role, ...opts });
const GLOSSARY = [
  // who / what is studied
  G(/飞行员|驾驶舱|机组|\bpilots?\b|\bcockpit\b/i, 'pilot', 'who', { person: true }),
  G(/驾驶员|司机|驾驶人|行车|\bdrivers?\b/i, 'driver', 'who', { person: true }),
  G(/学生|\bstudents?\b/i, 'student', 'who', { person: true }),
  G(/患者|病人|\bpatients?\b/i, 'patient', 'who', { person: true }),
  G(/老人|老年人|\belderly\b/i, 'elderly', 'who', { person: true }),
  G(/儿童|婴儿|\bchildren\b|\binfants?\b/i, 'child', 'who', { person: true }),
  G(/工人|作业人员|\bworkers?\b/i, 'worker', 'who', { person: true }),
  G(/行人|\bpedestrians?\b/i, 'pedestrian', 'who', { person: true }),
  G(/人脸|面部|\bfaces?\b|\bfacial\b/i, 'face', 'who', { person: true }),
  G(/用户|\busers?\b/i, 'user', 'who', { person: true }),
  G(/新能源(?:汽)?车|电动(?:汽)?车|\belectric vehicles?\b|\bEVs?\b/, 'electric vehicle', 'who'),
  G(/车辆|汽车|\bvehicles?\b/i, 'vehicle', 'who'),
  G(/刹车|制动|\bbrak(?:e|es|ing)\b/i, 'brake', 'who'),
  G(/轮胎|\btyres?\b|\btires?\b/i, 'tire', 'who'),
  G(/发动机|内燃机|\bengines?\b/i, 'engine', 'who'),
  G(/电机|马达|\bmotors?\b/i, 'motor', 'who'),
  G(/齿轮|变速箱|\bgears?\b|\bgearbox(?:es)?\b/i, 'gear', 'who'),
  G(/无人机|\bdrones?\b|\bUAV\b/i, 'UAV', 'who'),
  G(/机器人|\brobots?\b/i, 'robot', 'who'),
  G(/四足|\bquadruped\b/i, 'quadruped', 'who'),
  G(/机械臂|\brobotic arm\b|\bmanipulator\b/i, 'robotic arm', 'who'),
  G(/卫星|遥感|\bsatellite\b|\bremote sensing\b/i, 'remote sensing', 'who'),
  G(/水稻|\brice\b/i, 'rice', 'who'),
  G(/小麦|\bwheat\b/i, 'wheat', 'who'),
  G(/玉米|\bmaize\b|\bcorn\b/i, 'maize', 'who'),
  G(/农作物|作物|庄稼|\bcrops?\b/i, 'crop', 'who'),
  G(/植物|叶片|\bplants?\b|\bleaf\b/i, 'plant', 'who'),
  G(/材料|金属|合金|\bmaterials?\b|\balloys?\b/i, 'material', 'who'),
  G(/焊缝|焊接|\bweld(?:ing)?\b/i, 'weld', 'who'),
  G(/桥梁|\bbridges?\b/i, 'bridge', 'who'),
  G(/道路|路面|\broads?\b|\bpavement\b/i, 'road', 'who'),
  G(/电池|锂电|\bbattery\b|\bbatteries\b/i, 'battery', 'who'),
  G(/电网|电力|\bpower grid\b/i, 'power grid', 'who'),
  G(/风电|风机|\bwind turbines?\b/i, 'wind turbine', 'who'),
  G(/光伏|太阳能|\bphotovoltaic\b|\bsolar\b/i, 'photovoltaic', 'who'),
  G(/轴承|\bbearings?\b/i, 'bearing', 'who'),
  G(/股票|股价|\bstocks?\b/i, 'stock', 'who'),
  G(/医学影像|医疗影像|\bmedical imag(?:e|es|ing)\b/i, 'medical image', 'who'),
  G(/肿瘤|癌症|\btumou?rs?\b|\bcancer\b/i, 'tumor', 'who'),
  G(/心电|\bECG\b|\bEKG\b/i, 'ECG', 'who'),
  G(/冠心病|冠状动脉|\bcoronary\b/i, 'coronary artery disease', 'who'),
  G(/心脏病|心血管|心衰|心力衰竭|\bheart disease\b|\bcardiovascular\b|\bheart failure\b/i, 'heart disease', 'who'),
  G(/糖尿病|\bdiabet(?:es|ic)\b/i, 'diabetes', 'who'),
  G(/卒中|中风|\bstroke\b/i, 'stroke', 'who'),
  G(/脑电|\bEEG\b/i, 'EEG', 'who'),
  G(/蛋白质|\bproteins?\b/i, 'protein', 'who'),
  G(/分子|\bmolecules?\b|\bmolecular\b/i, 'molecule', 'who'),
  G(/文本|\btexts?\b/i, 'text', 'who'),
  G(/语音|\bspeech\b/i, 'speech', 'who'),
  G(/代码|源码|\bsource code\b/i, 'code', 'who'),
  G(/点云|\bpoint clouds?\b/i, 'point cloud', 'who'),
  G(/激光雷达|\blidar\b/i, 'LiDAR', 'who'),
  G(/视频|\bvideos?\b/i, 'video', 'who'),
  G(/网络流量|\bnetwork traffic\b/i, 'network traffic', 'who'),
  G(/交通|\btraffic\b/i, 'traffic', 'who'),
  G(/自动驾驶|\bautonomous driving\b|\bself-driving\b/i, 'autonomous driving', 'who'),
  G(/笔记软件|\bnote-taking\b/i, 'note-taking app', 'who'),
  G(/微服务|\bmicroservices?\b/i, 'microservice', 'who'),
  // what about it
  G(/疲劳|困倦|打瞌睡|瞌睡|\bfatigue\b|\bdrows(?:y|iness)\b/i, 'fatigue', 'what', { human: 'drowsiness', humanRelated: 'eye closure' }),
  G(/分心|注意力分散|\bdistract(?:ion|ed)\b/i, 'distraction', 'what'),
  G(/情绪|情感|\bemotions?\b|\bsentiment\b/i, 'emotion', 'what'),
  G(/表情|\bexpressions?\b/i, 'facial expression', 'what'),
  G(/姿态|姿势|\bposes?\b|\bposture\b/i, 'pose', 'what'),
  G(/手势|\bgestures?\b/i, 'gesture', 'what'),
  G(/跌倒|摔倒|\bfalls?\b/i, 'fall', 'what', { related: 'wearable sensor' }),
  G(/闭眼|眨眼|眼睛|眼部|\beye closure\b|\bblink(?:ing)?\b|\beyes?\b/i, 'eye closure', 'what'),
  G(/哈欠|打哈欠|\byawn(?:ing)?\b/i, 'yawning', 'what'),
  G(/心率|\bheart rate\b/i, 'heart rate', 'what'),
  G(/裂纹|裂缝|\bcracks?\b/i, 'crack', 'what', { related: 'nondestructive testing' }),
  G(/缺陷|瑕疵|\bdefects?\b/i, 'defect', 'what'),
  G(/故障|\bfaults?\b/i, 'fault', 'what'),
  G(/腐蚀|\bcorrosion\b/i, 'corrosion', 'what'),
  G(/磨损|\bwear\b/i, 'wear', 'what'),
  G(/噪声|噪音|\bnoise\b/i, 'noise', 'what'),
  G(/振动|震动|\bvibrations?\b/i, 'vibration', 'what'),
  G(/能量回收|再生制动|\bregenerative braking\b|\benergy recovery\b/i, 'regenerative braking', 'what'),
  G(/温度|热管理|\btemperature\b|\bthermal\b/i, 'temperature', 'what'),
  G(/病害|病虫害|\bdiseases?\b/i, 'disease', 'what'),
  G(/杂草|\bweeds?\b/i, 'weed', 'what'),
  G(/火灾|烟雾|火焰|\bfire\b|\bsmoke\b/i, 'fire', 'what'),
  G(/安全帽|头盔|\bhelmets?\b/i, 'helmet', 'what'),
  G(/车牌|\blicen[cs]e plates?\b/i, 'license plate', 'what'),
  G(/欺诈|诈骗|\bfraud\b/i, 'fraud', 'what'),
  G(/入侵|攻击|\bintrusions?\b|\battacks?\b/i, 'intrusion', 'what'),
  G(/漏洞|\bvulnerabilit(?:y|ies)\b/i, 'vulnerability', 'what'),
  G(/恶意软件|\bmalware\b/i, 'malware', 'what'),
  G(/垃圾邮件|\bspam\b/i, 'spam', 'what'),
  G(/谣言|虚假信息|假新闻|\bfake news\b|\bmisinformation\b/i, 'misinformation', 'what'),
  G(/寿命|剩余寿命|\bremaining useful life\b|\blifetime\b/i, 'remaining useful life', 'what', { related: 'degradation' }),
  G(/荷电状态|\bstate of charge\b|\bSOC\b/, 'state of charge', 'what'),
  G(/负荷|\bload\b/i, 'load', 'what'),
  G(/价格|股价|\bprices?\b/i, 'price', 'what'),
  G(/销量|需求量|\bsales\b|\bdemand\b/i, 'demand', 'what'),
  G(/流失|\bchurn\b/i, 'churn', 'what'),
  G(/步态|行走|站立|\bgait\b|\blocomotion\b|\bstanding\b/i, 'locomotion', 'what'),
  G(/路径|轨迹|\bpaths?\b|\btrajector(?:y|ies)\b/i, 'trajectory', 'what'),
  G(/物体|\bobjects?\b/i, 'object', 'what'),
  G(/字符|文字识别|\bOCR\b/i, 'OCR', 'what'),
  G(/摘要|\bsummari[sz]ation\b/i, 'summarization', 'what'),
  G(/翻译|\btranslation\b/i, 'machine translation', 'what'),
  G(/问答|\bquestion answering\b/i, 'question answering', 'what'),
  // 推荐 alone is mostly 「推荐方案 / 推荐给」, a request word; only a recommender system is a subject.
  G(/推荐(?:系统|算法|模型)|个性化推荐|\brecommender(?: systems?)?\b|\brecommendation (?:systems?|algorithms?)\b/i, 'recommender system', 'what'),
  G(/竞品|\bcompetitors?\b/i, 'competitor', 'what'),
  G(/定价|\bpricing\b/i, 'pricing', 'what'),
  G(/痛点|\bpain points?\b/i, 'user pain points', 'what'),
  G(/性能|\bperformance\b/i, 'performance', 'what'),
  G(/异步|\basync(?:hronous)?\b/i, 'async', 'what'),
  G(/部署|\bdeploy(?:ment)?\b/i, 'deployment', 'what'),
  // task
  G(/检测|探测|监测|识别出|\bdetect(?:ion|ing|or)?\b/i, 'detection', 'task', { data: true }),
  G(/识别|辨识|\brecogni(?:[sz]e|[sz]ing|tion)\b/i, 'recognition', 'task', { data: true }),
  G(/分割|\bsegment(?:ation)?\b/i, 'segmentation', 'task', { data: true }),
  G(/分类|\bclassif(?:y|ication|ier)\b/i, 'classification', 'task', { data: true }),
  G(/跟踪|追踪|\btrack(?:ing)?\b/i, 'tracking', 'task', { data: true }),
  G(/估计|估算|\bestimat(?:e|ion)\b/i, 'estimation', 'task', { data: true }),
  G(/预测|预报|\bpredict(?:ion)?\b|\bforecast(?:ing)?\b/i, 'prediction', 'task', { data: true }),
  G(/诊断|\bdiagnos(?:is|tic)\b/i, 'diagnosis', 'task', { data: true }),
  G(/预警|报警|\bwarning\b|\balarm\b/i, 'early warning', 'task'),
  G(/生成|\bgenerat(?:e|ion|ive)\b/i, 'generation', 'task'),
  G(/控制|\bcontrol(?:ler)?\b/i, 'control', 'task'),
  G(/规划|\bplanning\b/i, 'planning', 'task'),
  G(/优化|\boptimi[sz](?:e|ation)\b/i, 'optimization', 'task'),
  G(/重建|\breconstruct(?:ion)?\b/i, 'reconstruction', 'task'),
  G(/检索|\bretrieval\b/i, 'retrieval', 'task'),
  G(/仿真|模拟|\bsimulat(?:ion|or)\b/i, 'simulation', 'task'),
  G(/试验|测试|\btest(?:ing)?\b/i, 'testing', 'task'),
  G(/对比|比较|\bcompar(?:e|ison)\b/i, 'comparison', 'task'),
  // 调研 alone only says the floor should look things up; it is not the topic. Only a market study is one.
  G(/竞品分析|市场分析|市场调研|\bmarket analysis\b/i, 'market analysis', 'task'),
  // method
  G(/\bYOLO(?:v\d{1,2})?\b/i, 'YOLO', 'method'),
  G(/Transformer/i, 'transformer', 'method'),
  G(/大模型|大语言模型|\bLLMs?\b|\blarge language models?\b/i, 'large language model', 'method'),
  G(/强化学习|\breinforcement learning\b/i, 'reinforcement learning', 'method'),
  G(/深度学习|\bdeep learning\b/i, 'deep learning', 'method'),
  G(/机器学习|\bmachine learning\b/i, 'machine learning', 'method'),
  G(/逻辑回归|逻辑斯蒂回归|\blogistic regression\b/i, 'logistic regression', 'method'),
  G(/随机森林|\brandom forests?\b/i, 'random forest', 'method'),
  G(/梯度提升|\bXGBoost\b|\bLightGBM\b|\bgradient boosting\b/i, 'gradient boosting', 'method'),
  G(/卷积|\bCNN\b|\bconvolutional\b/i, 'CNN', 'method'),
  G(/图神经网络|\bGNN\b|\bgraph neural networks?\b/i, 'graph neural network', 'method'),
  G(/扩散模型|\bdiffusion models?\b/i, 'diffusion model', 'method'),
  G(/LSTM|长短期记忆/i, 'LSTM', 'method'),
  G(/联邦学习|\bfederated learning\b/i, 'federated learning', 'method'),
  G(/知识图谱|\bknowledge graphs?\b/i, 'knowledge graph', 'method'),
  G(/检索增强|\bRAG\b/, 'retrieval-augmented generation', 'method'),
  G(/PERCLOS/i, 'PERCLOS', 'method'),
  G(/\bRust\b/, 'Rust', 'method'),
  G(/Kubernetes|\bk8s\b/i, 'Kubernetes', 'method'),
  G(/计算机视觉|机器视觉|\bcomputer vision\b/i, 'computer vision', 'method'),
  // data and evidence the topic asks for
  G(/数据集|数据发布|公开数据|\bdatasets?\b/i, 'dataset', 'data', { data: true }),
  G(/框标注|边界框|标注框|\bbounding box(?:es)?\b/i, 'bounding box annotations', 'extra', { data: true }),
  G(/标注|\bannotat(?:ed|ions?)\b/i, 'annotations', 'extra', { data: true }),
  G(/实时|\breal-?time\b/i, 'real-time', 'extra'),
  G(/嵌入式|边缘设备|\bembedded\b|\bedge devices?\b|\bJetson\b/i, 'embedded', 'extra'),
  G(/轻量|\blightweight\b/i, 'lightweight', 'extra'),
  G(/低光|夜间|弱光|\blow[- ]light\b|\bnight(?:time)?\b/i, 'low light', 'extra'),
  G(/红外|\binfrared\b/i, 'infrared', 'extra'),
  G(/多模态|\bmultimodal\b/i, 'multimodal', 'extra'),
];

// Words that never carry the subject of an English topic.
const STOP = new Set(('a an the of for in on at by with and or to from via using use based towards toward into onto about over under '
  + 'is are be been was were this that these those it its we our you your they their i me my please can could should would will '
  + 'how what which who why when where whether not no yes do does did done make made get find check verify note list write read '
  + 'new novel approach approaches method methods study studies analysis review survey system systems framework frameworks '
  + 'paper papers project task tasks work topic research goal goals result results public source sources file files folder '
  + 'internal codename code-name private draft version some any all more most other such each both only also than then '
  + 'see look send mail email link links url page help want need like just here there via etc').split(' '));
const PERSON_ROLES = new Set(GLOSSARY.filter(g => g.person).map(g => g.en));
// Chinese words that only say what to do with the topic or link its words; never a subject on their own.
const FILLER_WORDS = /基于|关于|针对|面向|用于|有关|如何|怎么|怎样|怎样|帮我|帮忙|请你|请|一下|一个|一种|一些|进行|开展|实现|设计|研究|调研|调查|分析|综述|现状|进展|方案|方法|技术|系统|应用|问题|论文|算法|对比|比较|推荐|新型|新的|相关|以及|及其|还有|并且|主要|当前|目前|国内外|领域|方面|场景|情况|文件|资料|文档|项目|放在|位于/g;
const FILLER = new RegExp(FILLER_WORDS.source + '|[的地得和与及或在中对把让给为是有要做用从下上里等]', 'g');

// Take out what must never be searched: links, paths, mail addresses, and whatever follows an "internal code name" label.
function publicText(text) {
  return String(text || '')
    .replace(/(?:内部)?(?:代号|项目名|项目代号|code ?name|codename)\s*[:：]?\s*[A-Za-z0-9_.-]+/gi, ' ')
    .replace(/https?:\/\/\S+|\bwww\.\S+/gi, ' ')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ')
    .replace(/(?:~|\.{1,2})?(?:\/[^\s/，。；、]+){1,}\/?|[A-Za-z]:\\\S*/g, ' ')
    .replace(/\b10\.\d{4,9}\/\S+/g, ' ');
}

// The glossary terms found, in the order they appear, each tagged with its role.
function termsOf(text) {
  const found = [];
  for (const g of GLOSSARY) {
    const m = text.match(g.re);
    if (m && !found.some(f => f.en === g.en)) found.push({ ...g, at: m.index, len: m[0].length });
  }
  return found.sort((a, b) => a.at - b.at);
}

// Plain words of an English topic that the glossary does not know (e.g. "lidar"-like names it lacks). CamelCase, digits,
// capitals and underscores look like code names or identifiers and are skipped.
function plainWords(text, known) {
  if (/[一-鿿]/.test(text)) return [];
  const words = text.split(/[^A-Za-z-]+/).filter(w => /^[a-z][a-z-]{2,}$/.test(w) && !STOP.has(w) && !known.some(k => k.includes(w)));
  return [...new Set(words)].slice(0, 4);
}

// The Chinese words of the topic that no glossary entry or filler covers (two characters or more).
function unknownChinese(text) {
  let rest = text;
  for (const g of GLOSSARY) rest = rest.replace(new RegExp(g.re.source, g.re.flags.includes('g') ? g.re.flags : g.re.flags + 'g'), ' ');
  return (rest.replace(FILLER, ' ').match(/[一-鿿]{2,}/g) || []);
}

// The topic's own Chinese key words in order, with fillers taken out: e.g. 「基于深度学习的刹车片磨损检测」 → 「深度学习 刹车片磨损检测」.
function chineseQuery(text) {
  const words = (text.replace(FILLER_WORDS, ' ').replace(/[的和与及或、，。；：]/g, ' ').match(/[一-鿿]{2,}/g) || []).filter(w => w.length <= 12);
  const query = [...new Set(words)].slice(0, 5).join(' ');
  return query.length >= 2 && query.length <= 40 ? query : '';
}

const join = parts => [...new Set(parts.filter(Boolean).join(' ').split(' '))].join(' ').trim();

// goal: the topic's own words (title, description, the ask). context: words only used to recognise the subject (e.g. the
// project folder's name); only glossary terms found there are used, never its plain words.
function topicQueries(goal, context = '') {
  const own = publicText(goal);
  const terms = termsOf(own + ' \n ' + publicText(context));
  const pick = role => terms.filter(t => t.role === role);
  const who = pick('who'), what = pick('what'), task = pick('task'), method = pick('method'), extra = pick('extra');
  const plain = plainWords(own, terms.map(t => t.en.toLowerCase()));
  const unknown = /[一-鿿]/.test(own) ? unknownChinese(own) : [];
  if (!what.length && !task.length && plain.length + who.length + method.length < 2)
    return unknown.length && terms.length ? [chineseQuery(own)].filter(Boolean) : [];
  const people = who.some(w => PERSON_ROLES.has(w.en));
  const main = what.slice(0, 2).map(w => (people && w.human) || w.en);
  const alt = what.slice(0, 2).map(w => (people && w.human) ? w.en : (w.alt || w.en));
  // An English topic's own plain words (e.g. "radar", "smart watches") are its subject when the glossary names none.
  const subject = join(who.length ? who.slice(0, 2).map(w => w.en) : plain.slice(0, 3));
  const related = what.slice(0, 1).map(w => (people && w.humanRelated) || w.related).filter(Boolean);
  // 「比较」 says how, not what: a real task named anywhere in the topic (预测、检测…) leads the queries instead.
  const job = (task.find(t => t.en !== 'comparison') || task[0])?.en;
  const wantsData = terms.some(t => t.data);
  const core = join([subject, ...main, job]);
  const queries = [
    join([core, wantsData ? 'dataset' : '']),
    join([method[0]?.en, subject, ...alt, job]),
    join([...main.slice(0, 1), ...extra.slice(0, 2).map(e => e.en), ...(extra.length ? [] : related.length ? related : [job, 'review'])]),
    join([...main, job, method[0] && method[0].en !== 'YOLO' ? method[0].en : '']),
    join([core, ...plain.filter(w => !core.includes(w)).slice(0, 2)]),
  ];
  // A query must name what is studied: a task, method or "dataset" alone ("detection dataset") matches any field.
  const named = [...who, ...what].flatMap(t => [t.en, t.human, t.alt, t.humanRelated]).filter(Boolean).map(n => n.toLowerCase()).concat(plain);
  const english = queries.map(q => q.split(' ').slice(0, 8).join(' '))
    .filter(q => q.split(' ').length >= 2 && named.some(n => q.toLowerCase().includes(n)));
  const chinese = unknown.length ? chineseQuery(own) : '';
  // With no known subject (e.g. 「光刻胶缺陷检测」 → only "defect detection"), the Chinese words lead, they name it.
  const lead = who.length || plain.length ? 1 : 0;
  return [...new Set([...english.slice(0, lead), chinese, ...english.slice(lead)].filter(Boolean))].slice(0, 4);
}

module.exports = { topicQueries, publicText, GLOSSARY };
