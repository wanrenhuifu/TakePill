export interface CompoundIngredientHint {
  readonly labelName: string;
  readonly inn: string;
}

export interface CompoundFormulaHint {
  readonly canonicalName: string;
  readonly patterns: readonly string[];
  readonly typicalIngredients: readonly CompoundIngredientHint[];
  readonly warning: string;
}

/**
 * Inorganic salts and minerals where the salt itself IS the active ingredient.
 * Stripping prefixes/suffixes from these would corrupt clinical identity.
 */
export const PROTECTED_SALT_COMPOUNDS: ReadonlySet<string> = new Set([
  '氯化钾', '碳酸钙', '碳酸氢钠', '硫酸亚铁', '硫酸镁', '葡萄糖酸钙', '葡萄糖酸锌',
  '枸橼酸钾', '氯化钠', '铝碳酸镁', '氧化镁', '氢氧化铝', '氢氧化镁', '磷酸氢钙',
  '乳酸钙', '碳酸锂', '枸橼酸铋钾', '硫酸锌', '葡萄糖酸亚铁', '琥珀酸亚铁', '富马酸亚铁',
  '门冬氨酸钾镁', '氯化钙', '碘化钾', '溴化钾',
  'potassium chloride', 'calcium carbonate', 'sodium bicarbonate', 'ferrous sulfate',
  'magnesium sulfate', 'calcium gluconate', 'zinc gluconate', 'potassium citrate',
  'sodium chloride', 'hydrotalcite', 'magnesium oxide', 'aluminum hydroxide',
  'magnesium hydroxide', 'lithium carbonate', 'calcium lactate', 'calcium citrate',
  'bismuth subcitrate', 'zinc sulfate', 'ferrous fumarate', 'ferrous succinate',
  'calcium chloride', 'potassium iodide', 'magnesium carbonate',
]);

const CN_DOSAGE_SUFFIXES = [
  '肠溶缓释胶囊', '肠溶缓释片', '肠溶微丸胶囊', '缓释微丸胶囊', '缓释滴丸',
  '缓释胶囊', '缓释片', '缓释颗粒', '缓释混悬液', '控释片', '控释胶囊',
  '肠溶胶囊', '肠溶片', '肠溶颗粒', '分散片', '咀嚼片', '泡腾片', '口崩片',
  '口腔崩解片', '含片', '舌下片', '薄膜衣片', '糖衣片', '双层片', '素片',
  '干混悬剂', '口服混悬液', '混悬液', '混悬剂', '混悬滴剂', '口服溶液', '口服液',
  '糖浆剂', '糖浆', '滴丸', '软胶囊', '硬胶囊', '胶囊剂', '胶囊', '颗粒剂', '颗粒',
  '片剂', '片', '散剂', '散', '合剂', '冲剂', '滴剂', '滴眼液', '滴鼻液', '眼膏',
  '喷雾剂', '气雾剂', '吸入粉雾剂', '吸入剂', '雾化吸入用混悬液', '乳膏剂', '乳膏',
  '软膏剂', '软膏', '凝胶剂', '凝胶', '贴剂', '贴膏', '贴', '洗剂', '溶液剂', '溶液',
  '栓剂', '栓', '丸剂', '丸', '口服', '外用', '注射用', '注射液', '粉针剂',
] as const;

const CN_SALT_PREFIXES = [
  '苯磺酸左旋', '苯磺酸右旋', '苯磺酸', '甲苯磺酸', '甲磺酸', '盐酸左旋', '盐酸',
  '氢溴酸', '氢氯酸', '酒石酸', '琥珀酸', '马来酸', '富马酸', '磷酸', '硫酸',
  '枸橼酸', '柠檬酸', '醋酸', '乙酸', '硝酸', '丙酸', '戊酸', '草酸', '草酸盐',
  '己二酸', '棕榈酸', '硬脂酸', '硬酯酸', '门冬氨酸', '天冬氨酸', '泛酸', '水杨酸',
  '二盐酸', 'L-', 'D-',
] as const;

const CN_SALT_SUFFIXES = [
  '二水合物', '一水合物', '半水合物', '三水合物', '无水物',
  '钠', '钾', '钙', '镁', '铝', '锌', '铵', '铁',
] as const;

const EN_STRIP_SUFFIXES = [
  'extended-release', 'extended release', 'sustained-release', 'sustained release',
  'delayed-release', 'delayed release', 'controlled-release', 'controlled release',
  'dihydrochloride', 'hydrochloride', 'hydrobromide', 'hemihydrate', 'monohydrate',
  'dihydrate', 'trihydrate', 'anhydrous', 'mesylate', 'mesilate', 'besylate', 'besilate',
  'tartrate', 'succinate', 'maleate', 'fumarate', 'citrate', 'acetate', 'sulfate',
  'sulphate', 'phosphate', 'nitrate', 'gluconate', 'lactate', 'propionate', 'valerate',
  'butyrate', 'oxalate', 'aspartate', 'adipate', 'stearate', 'palmitate', 'pamoate',
  'sodium', 'potassium', 'calcium', 'magnesium', 'aluminum', 'aluminium', 'zinc',
  'ammonium', 'hcl', 'tablets', 'tablet', 'capsules', 'capsule', 'suspension',
  'solution', 'syrup', 'granules', 'powder', 'cream', 'ointment', 'gel', 'patch',
  'injection', 'oral', 'er', 'sr', 'xr', 'dr', 'cr', 'ec', 'odt',
] as const;

function normalizeBasic(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

function hasCjk(value: string): boolean {
  return /[\u3400-\u9fff]/.test(value);
}

/**
 * Strips common pharmaceutical salt forms, hydrates, and dosage-form suffixes
 * while preserving inorganic salts whose salt itself is the active substance.
 */
export function stripSaltAndDosageForm(raw: string): string {
  let value = normalizeBasic(raw);
  if (!value) return '';
  if (PROTECTED_SALT_COMPOUNDS.has(value)) return value;

  // Strip parenthetical qualifiers like "布洛芬（糖衣）" or "ibuprofen (as sodium)"
  const withoutParens = value.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (withoutParens && withoutParens !== value && !PROTECTED_SALT_COMPOUNDS.has(withoutParens)) {
    value = withoutParens;
  }

  // Strip leading English modifiers such as "sodium levothyroxine" -> keep only trailing salt stripping for English
  // For Chinese, strip dosage suffixes first, then check protected whitelist before stripping salt prefixes/suffixes.
  if (hasCjk(value)) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const suffix of CN_DOSAGE_SUFFIXES) {
        if (value.endsWith(suffix) && value.length - suffix.length >= 2) {
          value = value.slice(0, -suffix.length).trim();
          changed = true;
          break;
        }
      }
    }
    if (PROTECTED_SALT_COMPOUNDS.has(value)) return value;
    changed = true;
    while (changed) {
      changed = false;
      for (const prefix of CN_SALT_PREFIXES) {
        if (value.startsWith(prefix) && value.length - prefix.length >= 2) {
          const candidate = value.slice(prefix.length).trim();
          if (!PROTECTED_SALT_COMPOUNDS.has(candidate)) {
            value = candidate;
            changed = true;
            break;
          }
        }
      }
    }
    if (PROTECTED_SALT_COMPOUNDS.has(value)) return value;
    for (const suffix of CN_SALT_SUFFIXES) {
      if (value.endsWith(suffix) && value.length - suffix.length >= 2) {
        // Keep short names like "钙" / "铁" intact and never strip protected compounds
        value = value.slice(0, -suffix.length).trim();
        break;
      }
    }
    return value;
  }

  // English salt/hydrate/dosage suffix stripping
  let changed = true;
  while (changed) {
    changed = false;
    if (PROTECTED_SALT_COMPOUNDS.has(value)) return value;
    for (const suffix of EN_STRIP_SUFFIXES) {
      const token = ` ${suffix}`;
      if (value.endsWith(token) && value.length - token.length >= 3) {
        value = value.slice(0, -token.length).trim();
        changed = true;
        break;
      }
    }
  }
  return value;
}

/**
 * Curated Chinese generic names, common brand names, and dietary supplements
 * mapped to canonical lowercase names present in takepill.db (DDInter 2.0 / iDISK 2.0).
 * Every target is verified by unit test against packages/core/assets/takepill.db.
 */
export const CN_DRUG_ALIASES: Readonly<Record<string, string>> = {
  // === 解热镇痛 / NSAIDs / 感冒相关 ===
  '对乙酰氨基酚': 'acetaminophen',
  '扑热息痛': 'acetaminophen',
  '必理通': 'acetaminophen',
  '泰诺林': 'acetaminophen',
  '百服宁': 'acetaminophen',
  'paracetamol': 'acetaminophen',
  'tylenol': 'acetaminophen',
  '布洛芬': 'ibuprofen',
  '芬必得': 'ibuprofen',
  '美林': 'ibuprofen',
  'advil': 'ibuprofen',
  'motrin': 'ibuprofen',
  '萘普生': 'naproxen',
  '双氯芬酸': 'diclofenac',
  '扶他林': 'diclofenac',
  '塞来昔布': 'celecoxib',
  '西乐葆': 'celecoxib',
  '美洛昔康': 'meloxicam',
  '吲哚美辛': 'indomethacin',
  '阿司匹林': 'acetylsalicylic acid',
  '拜阿司匹灵': 'acetylsalicylic acid',
  'aspirin': 'acetylsalicylic acid',
  '氯苯那敏': 'chlorpheniramine',
  '扑尔敏': 'chlorpheniramine',
  '马来酸氯苯那敏': 'chlorpheniramine',
  '苯海拉明': 'diphenhydramine',
  '右美沙芬': 'dextromethorphan',
  '伪麻黄碱': 'pseudoephedrine',
  '金刚烷胺': 'amantadine',
  '咖啡因': 'caffeine',
  '乙酰半胱氨酸': 'acetylcysteine',
  '富露施': 'acetylcysteine',
  '可待因': 'codeine',
  '曲马多': 'tramadol',
  '秋水仙碱': 'colchicine',
  '别嘌醇': 'allopurinol',
  '非布司他': 'febuxostat',

  // === 抗过敏 / 呼吸系统 ===
  '氯雷他定': 'loratadine',
  '开瑞坦': 'loratadine',
  '地氯雷他定': 'desloratadine',
  '恩理思': 'desloratadine',
  '西替利嗪': 'cetirizine',
  '仙特明': 'cetirizine',
  '左西替利嗪': 'levocetirizine',
  '迪皿': 'levocetirizine',
  '非索非那定': 'fexofenadine',
  '孟鲁司特': 'montelukast',
  '顺尔宁': 'montelukast',
  '异丙托溴铵': 'ipratropium',
  '噻托溴铵': 'tiotropium',
  '思力华': 'tiotropium',
  '沙丁胺醇': 'salbutamol',
  '万托林': 'salbutamol',
  'albuterol': 'salbutamol',
  '特布他林': 'terbutaline',
  '布地奈德': 'budesonide',
  '普米克': 'budesonide',
  '氟替卡松': 'fluticasone',
  '辅舒良': 'fluticasone',
  '沙美特罗': 'salmeterol',
  '福莫特罗': 'formoterol',
  '茶碱': 'theophylline',
  '氨茶碱': 'aminophylline',
  '酮替芬': 'ketotifen',
  '赛庚啶': 'cyproheptadine',
  '异丙嗪': 'promethazine',

  // === 降压 / 心血管 ===
  '氨氯地平': 'amlodipine',
  '苯磺酸氨氯地平': 'amlodipine',
  '络活喜': 'amlodipine',
  '左氨氯地平': 'levamlodipine',
  '施慧达': 'levamlodipine',
  '硝苯地平': 'nifedipine',
  '拜新同': 'nifedipine',
  '非洛地平': 'felodipine',
  '波依定': 'felodipine',
  '地尔硫卓': 'diltiazem',
  '维拉帕米': 'verapamil',
  '缬沙坦': 'valsartan',
  '代文': 'valsartan',
  '氯沙坦': 'losartan',
  '科素亚': 'losartan',
  '厄贝沙坦': 'irbesartan',
  '安博维': 'irbesartan',
  '替米沙坦': 'telmisartan',
  '美卡素': 'telmisartan',
  '奥美沙坦': 'olmesartan',
  '依那普利': 'enalapril',
  '悦宁定': 'enalapril',
  '赖诺普利': 'lisinopril',
  '培哚普利': 'perindopril',
  '雅施达': 'perindopril',
  '雷米普利': 'ramipril',
  '卡托普利': 'captopril',
  '贝那普利': 'benazepril',
  '洛汀新': 'benazepril',
  '福辛普利': 'fosinopril',
  '沙库巴曲': 'sacubitril',
  '美托洛尔': 'metoprolol',
  '倍他乐克': 'metoprolol',
  '比索洛尔': 'bisoprolol',
  '康忻': 'bisoprolol',
  '阿替洛尔': 'atenolol',
  '普萘洛尔': 'propranolol',
  '心得安': 'propranolol',
  '卡维地洛': 'carvedilol',
  '拉贝洛尔': 'labetalol',
  '氢氯噻嗪': 'hydrochlorothiazide',
  '吲达帕胺': 'indapamide',
  '寿比山': 'indapamide',
  '呋塞米': 'furosemide',
  '速尿': 'furosemide',
  '托拉塞米': 'torasemide',
  'torsemide': 'torasemide',
  '螺内酯': 'spironolactone',
  '安体舒通': 'spironolactone',
  '依普利酮': 'eplerenone',
  '多沙唑嗪': 'doxazosin',
  '特拉唑嗪': 'terazosin',
  '坦索罗辛': 'tamsulosin',
  '哈乐': 'tamsulosin',
  '非那雄胺': 'finasteride',
  '保法止': 'finasteride',
  '保列治': 'finasteride',
  '度他雄胺': 'dutasteride',
  '地高辛': 'digoxin',
  '胺碘酮': 'amiodarone',
  '可达龙': 'amiodarone',
  '普罗帕酮': 'propafenone',
  '心律平': 'propafenone',
  '硝酸甘油': 'nitroglycerin',
  '单硝酸异山梨酯': 'isosorbide mononitrate',
  '硝酸异山梨酯': 'isosorbide dinitrate',
  '伊伐布雷定': 'ivabradine',
  '伊布替尼': 'ibrutinib',
  '西地那非': 'sildenafil',
  '他达拉非': 'tadalafil',

  // === 降脂 ===
  '阿托伐他汀': 'atorvastatin',
  '阿托伐他汀钙': 'atorvastatin',
  '立普妥': 'atorvastatin',
  '瑞舒伐他汀': 'rosuvastatin',
  '瑞舒伐他汀钙': 'rosuvastatin',
  '可定': 'rosuvastatin',
  '辛伐他汀': 'simvastatin',
  '舒降之': 'simvastatin',
  '普伐他汀': 'pravastatin',
  '氟伐他汀': 'fluvastatin',
  '匹伐他汀': 'pitavastatin',
  '洛伐他汀': 'lovastatin',
  '依折麦布': 'ezetimibe',
  '益适纯': 'ezetimibe',
  '非诺贝特': 'fenofibrate',
  '力平之': 'fenofibrate',
  '吉非罗齐': 'gemfibrozil',

  // === 抗凝 / 抗血小板 ===
  '华法林': 'warfarin',
  '华法林钠': 'warfarin',
  '氯吡格雷': 'clopidogrel',
  '波立维': 'clopidogrel',
  '泰嘉': 'clopidogrel',
  '替格瑞洛': 'ticagrelor',
  '倍林达': 'ticagrelor',
  '西洛他唑': 'cilostazol',
  '培达': 'cilostazol',
  '利伐沙班': 'rivaroxaban',
  '拜瑞妥': 'rivaroxaban',
  '阿哌沙班': 'apixaban',
  '艾乐妥': 'apixaban',
  '依度沙班': 'edoxaban',
  '肝素': 'heparin',
  '依诺肝素': 'enoxaparin',

  // === 降糖 ===
  '二甲双胍': 'metformin',
  '盐酸二甲双胍': 'metformin',
  '格华止': 'metformin',
  '格列美脲': 'glimepiride',
  '亚莫利': 'glimepiride',
  '格列吡嗪': 'glipizide',
  '格列本脲': 'glyburide',
  '阿卡波糖': 'acarbose',
  '拜唐苹': 'acarbose',
  '瑞格列奈': 'repaglinide',
  '诺和龙': 'repaglinide',
  '那格列奈': 'nateglinide',
  '吡格列酮': 'pioglitazone',
  '西格列汀': 'sitagliptin',
  '捷诺维': 'sitagliptin',
  '沙格列汀': 'saxagliptin',
  '利格列汀': 'linagliptin',
  '欧唐宁': 'linagliptin',
  '达格列净': 'dapagliflozin',
  '安达唐': 'dapagliflozin',
  '恩格列净': 'empagliflozin',
  '欧唐静': 'empagliflozin',
  '卡格列净': 'canagliflozin',
  '司美格鲁肽': 'semaglutide',
  '利拉鲁肽': 'liraglutide',
  '度拉糖肽': 'dulaglutide',
  '艾塞那肽': 'exenatide',
  '胰岛素': 'insulin',

  // === 抗生素 / 抗真菌 / 抗病毒 ===
  '阿莫西林': 'amoxicillin',
  '克拉维酸': 'clavulanic acid',
  '氨苄西林': 'ampicillin',
  '青霉素': 'benzylpenicillin',
  'penicillin g': 'benzylpenicillin',
  '头孢克洛': 'cefaclor',
  '希刻劳': 'cefaclor',
  '头孢呋辛': 'cefuroxime',
  '西力欣': 'cefuroxime',
  '头孢克肟': 'cefixime',
  '头孢氨苄': 'cephalexin',
  '头孢拉定': 'cefradine',
  'cephradine': 'cefradine',
  '头孢地尼': 'cefdinir',
  '头孢曲松': 'ceftriaxone',
  '头孢他啶': 'ceftazidime',
  '头孢泊肟': 'cefpodoxime',
  '阿奇霉素': 'azithromycin',
  '希舒美': 'azithromycin',
  '克拉霉素': 'clarithromycin',
  '红霉素': 'erythromycin',
  '左氧氟沙星': 'levofloxacin',
  '可乐必妥': 'levofloxacin',
  '环丙沙星': 'ciprofloxacin',
  '莫西沙星': 'moxifloxacin',
  '拜复乐': 'moxifloxacin',
  '诺氟沙星': 'norfloxacin',
  '氧氟沙星': 'ofloxacin',
  '甲硝唑': 'metronidazole',
  '替硝唑': 'tinidazole',
  '多西环素': 'doxycycline',
  '米诺环素': 'minocycline',
  '四环素': 'tetracycline',
  '克林霉素': 'clindamycin',
  '磷霉素': 'fosfomycin',
  '呋喃妥因': 'nitrofurantoin',
  '磺胺甲噁唑': 'sulfamethoxazole',
  '甲氧苄啶': 'trimethoprim',
  '利福平': 'rifampicin',
  'rifampin': 'rifampicin',
  '异烟肼': 'isoniazid',
  '氟康唑': 'fluconazole',
  '大扶康': 'fluconazole',
  '伊曲康唑': 'itraconazole',
  '斯皮仁诺': 'itraconazole',
  '酮康唑': 'ketoconazole',
  '特比萘芬': 'terbinafine',
  '克霉唑': 'clotrimazole',
  '咪康唑': 'miconazole',
  '阿昔洛韦': 'acyclovir',
  '伐昔洛韦': 'valaciclovir',
  'valacyclovir': 'valaciclovir',
  '更昔洛韦': 'ganciclovir',
  '奥司他韦': 'oseltamivir',
  '达菲': 'oseltamivir',
  '玛巴洛沙韦': 'baloxavir marboxil',
  '速福达': 'baloxavir marboxil',
  '恩替卡韦': 'entecavir',
  '博路定': 'entecavir',

  // === 消化系统 ===
  '奥美拉唑': 'omeprazole',
  '洛赛克': 'omeprazole',
  '艾司奥美拉唑': 'esomeprazole',
  '耐信': 'esomeprazole',
  '兰索拉唑': 'lansoprazole',
  '泮托拉唑': 'pantoprazole',
  '雷贝拉唑': 'rabeprazole',
  '波利特': 'rabeprazole',
  '法莫替丁': 'famotidine',
  '西咪替丁': 'cimetidine',
  '雷尼替丁': 'ranitidine',
  '硫糖铝': 'sucralfate',
  '甲氧氯普胺': 'metoclopramide',
  '胃复安': 'metoclopramide',
  '洛哌丁胺': 'loperamide',
  '易蒙停': 'loperamide',
  '乳果糖': 'lactulose',
  '杜密克': 'lactulose',
  '聚乙二醇': 'polyethylene glycol',
  '比沙可啶': 'bisacodyl',
  '美沙拉嗪': 'mesalazine',
  'mesalamine': 'mesalazine',
  '熊去氧胆酸': 'ursodeoxycholic acid',
  '优思弗': 'ursodeoxycholic acid',
  'ursodiol': 'ursodeoxycholic acid',
  '昂丹司琼': 'ondansetron',

  // === 甲状腺 / 激素 / 骨质 ===
  '左甲状腺素': 'levothyroxine',
  '左甲状腺素钠': 'levothyroxine',
  '优甲乐': 'levothyroxine',
  '甲巯咪唑': 'methimazole',
  '赛治': 'methimazole',
  '丙硫氧嘧啶': 'propylthiouracil',
  '泼尼松': 'prednisone',
  '强的松': 'prednisone',
  '泼尼松龙': 'prednisolone',
  '甲泼尼龙': 'methylprednisolone',
  '美卓乐': 'methylprednisolone',
  '地塞米松': 'dexamethasone',
  '氢化可的松': 'hydrocortisone',
  '阿仑膦酸钠': 'alendronic acid',
  '福善美': 'alendronic acid',
  'alendronate': 'alendronic acid',
  '雌二醇': 'estradiol',
  '黄体酮': 'progesterone',

  // === 神经 / 精神 / 镇静助眠 ===
  '唑吡坦': 'zolpidem',
  '思诺思': 'zolpidem',
  '佐匹克隆': 'zopiclone',
  '右佐匹克隆': 'eszopiclone',
  '艾司唑仑': 'estazolam',
  '阿普唑仑': 'alprazolam',
  '地西泮': 'diazepam',
  '劳拉西泮': 'lorazepam',
  '氯硝西泮': 'clonazepam',
  '舍曲林': 'sertraline',
  '左洛复': 'sertraline',
  '氟西汀': 'fluoxetine',
  '百忧解': 'fluoxetine',
  '帕罗西汀': 'paroxetine',
  '西酞普兰': 'citalopram',
  '艾司西酞普兰': 'escitalopram',
  '来士普': 'escitalopram',
  '文拉法辛': 'venlafaxine',
  '度洛西汀': 'duloxetine',
  '米氮平': 'mirtazapine',
  '曲唑酮': 'trazodone',
  '阿米替林': 'amitriptyline',
  '加巴喷丁': 'gabapentin',
  '普瑞巴林': 'pregabalin',
  '乐瑞卡': 'pregabalin',
  '卡马西平': 'carbamazepine',
  '奥卡西平': 'oxcarbazepine',
  '丙戊酸钠': 'valproic acid',
  '丙戊酸': 'valproic acid',
  '德巴金': 'valproic acid',
  '左乙拉西坦': 'levetiracetam',
  '开浦兰': 'levetiracetam',
  '拉莫三嗪': 'lamotrigine',
  '苯妥英钠': 'phenytoin',
  '苯巴比妥': 'phenobarbital',
  '托吡酯': 'topiramate',
  '多奈哌齐': 'donepezil',
  '安理申': 'donepezil',
  '美金刚': 'memantine',
  '左旋多巴': 'levodopa',
  '普拉克索': 'pramipexole',
  '喹硫平': 'quetiapine',
  '奥氮平': 'olanzapine',
  '利培酮': 'risperidone',
  '阿立哌唑': 'aripiprazole',
  '碳酸锂': 'lithium',

  // === 免疫 / 抗肿瘤（常见口服） ===
  '甲氨蝶呤': 'methotrexate',
  '羟氯喹': 'hydroxychloroquine',
  '纷乐': 'hydroxychloroquine',
  '柳氮磺吡啶': 'sulfasalazine',
  '环孢素': 'cyclosporine',
  '他克莫司': 'tacrolimus',
  '吗替麦考酚酯': 'mycophenolate mofetil',
  '硫唑嘌呤': 'azathioprine',
  '来氟米特': 'leflunomide',
  '他莫昔芬': 'tamoxifen',

  // === 维生素 / 矿物质 / 膳食补充剂 ===
  '碳酸钙': 'calcium carbonate',
  '钙尔奇': 'calcium carbonate',
  '氯化钾': 'potassium chloride',
  '硫酸亚铁': 'ferrous sulfate',
  '维生素d': 'cholecalciferol',
  '维生素d3': 'cholecalciferol',
  '胆钙化醇': 'cholecalciferol',
  '骨化三醇': 'calcitriol',
  '罗盖全': 'calcitriol',
  '维生素c': 'ascorbic acid',
  '抗坏血酸': 'ascorbic acid',
  '维生素b12': 'cyanocobalamin',
  '甲钴胺': 'mecobalamin',
  '弥可保': 'mecobalamin',
  '叶酸': 'folic acid',
  '维生素e': 'vitamin e',
  '维生素a': 'vitamin a',
  '维生素k': 'phylloquinone',
  '红曲米': 'red yeast rice',
  '红曲': 'red yeast rice',
  '鱼油': 'fish oil',
  'omega-3': 'omega-3 fatty acids',
  '深海鱼油': 'fish oil',
  '银杏叶': 'ginkgo biloba',
  '银杏': 'ginkgo biloba',
  '圣约翰草': "st. john's wort",
  '贯叶连翘': "st. john's wort",
  '辅酶q10': 'co q10',
  'coenzyme q10': 'co q10',
  '褪黑素': 'melatonin',
  '人参': 'ginseng',
  '姜黄素': 'curcumin',
  '大蒜素': 'garlic',
  '氨基葡萄糖': 'glucosamine',
  '软骨素': 'chondroitin',
  '益生菌': 'probiotics',
  '蔓越莓': 'cranberry',
  '奶蓟草': 'milk thistle',
  '水飞蓟素': 'silymarin',
  '锌': 'zinc',
  '铁': 'iron',
  '镁': 'magnesium',
  '硒': 'selenium',
};

/**
 * High-frequency Chinese OTC compound cold/flu products that often contain
 * hidden Western active ingredients (especially acetaminophen / chlorpheniramine).
 * Returned strictly as unverified hints requiring user box verification.
 */
export const CN_COMPOUND_FORMULAS: readonly CompoundFormulaHint[] = [
  {
    canonicalName: '999感冒灵（请核对药盒成分）',
    patterns: ['999感冒灵', '三九感冒灵', '感冒灵颗粒', '感冒灵胶囊', '感冒灵'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
      { labelName: '咖啡因（常见含）', inn: 'caffeine' },
    ],
    warning: '常见版本含对乙酰氨基酚、氯苯那敏、咖啡因等西药成分；请对照药盒【成份】栏核实每袋含量后再查重药。',
  },
  {
    canonicalName: '维C银翘片（请核对药盒成分）',
    patterns: ['维c银翘片', '维c银翘'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
      { labelName: '维生素C（常见含）', inn: 'ascorbic acid' },
    ],
    warning: '虽名为银翘片，但常见版本含对乙酰氨基酚与氯苯那敏，切勿与退烧药或感冒灵盲目叠加。',
  },
  {
    canonicalName: '感康 / 复方氨酚烷胺',
    patterns: ['感康', '复方氨酚烷胺'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '盐酸金刚烷胺（常见含）', inn: 'amantadine' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
      { labelName: '咖啡因（常见含）', inn: 'caffeine' },
    ],
    warning: '含多种西药活性成分，叠加其他退烧药或抗过敏药易重复超量。',
  },
  {
    canonicalName: '快克 / 复方氨酚烷胺',
    patterns: ['快克'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '盐酸金刚烷胺（常见含）', inn: 'amantadine' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
      { labelName: '咖啡因（常见含）', inn: 'caffeine' },
    ],
    warning: '含多种西药活性成分，请核对药盒每粒含量并避免与含对乙酰氨基酚的感冒药叠吃。',
  },
  {
    canonicalName: '白加黑 / 氨酚伪麻美芬',
    patterns: ['白加黑', '氨酚伪麻美芬', '氨麻苯美'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '盐酸伪麻黄碱（常见含）', inn: 'pseudoephedrine' },
      { labelName: '氢溴酸右美沙芬（常见含）', inn: 'dextromethorphan' },
    ],
    warning: '日片与夜片成分不同（夜片常另含苯海拉明），请拍下药盒【成份】核实。',
  },
  {
    canonicalName: '泰诺感冒片 / 酚麻美敏',
    patterns: ['泰诺感冒', '酚麻美敏', '泰诺'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '盐酸伪麻黄碱（常见含）', inn: 'pseudoephedrine' },
      { labelName: '氢溴酸右美沙芬（常见含）', inn: 'dextromethorphan' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
    ],
    warning: '注意区分「泰诺林」（单一对乙酰氨基酚）与「泰诺感冒片」（含四种成分）；请以药盒为准。',
  },
  {
    canonicalName: '新康泰克（复方盐酸伪麻黄碱）',
    patterns: ['新康泰克'],
    typicalIngredients: [
      { labelName: '盐酸伪麻黄碱（常见含）', inn: 'pseudoephedrine' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
    ],
    warning: '新康泰克蓝装与红装成分不同（红装常另含对乙酰氨基酚和右美沙芬），请务必核对包装颜色和【成份】栏。',
  },
  {
    canonicalName: '氨酚黄那敏（含小儿）',
    patterns: ['小儿氨酚黄那敏', '氨酚黄那敏'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '马来酸氯苯那敏（常见含）', inn: 'chlorpheniramine' },
    ],
    warning: '儿童制剂严格按体重核对，请勿与其他退烧药或感冒药擅自叠用。',
  },
  {
    canonicalName: '日夜百服咛',
    patterns: ['日夜百服咛'],
    typicalIngredients: [
      { labelName: '对乙酰氨基酚（常见含）', inn: 'acetaminophen' },
      { labelName: '盐酸伪麻黄碱（常见含）', inn: 'pseudoephedrine' },
      { labelName: '氢溴酸右美沙芬（常见含）', inn: 'dextromethorphan' },
    ],
    warning: '日片与夜片成分不同，请对照药盒核对单次剂量与间隔。',
  },
];

export function lookupCompoundFormulaHint(name: string): CompoundFormulaHint | null {
  const normalized = normalizeBasic(name);
  if (!normalized) return null;
  for (const formula of CN_COMPOUND_FORMULAS) {
    if (formula.patterns.some((pattern) => normalized.includes(normalizeBasic(pattern)))) {
      return formula;
    }
  }
  return null;
}

/**
 * Offline deterministic detector for medication names mentioned in a user's
 * plain-Chinese message (used when no API key is configured). Longest match wins.
 */
export function findOfflineDrugMentions(text: string): readonly {
  readonly label: string;
  readonly inn?: string;
  readonly compound?: CompoundFormulaHint;
}[] {
  const normalized = normalizeBasic(text);
  if (!normalized) return [];
  const hits: { start: number; end: number; label: string; inn?: string; compound?: CompoundFormulaHint }[] = [];

  // 1. Compound formulas first (longest pattern wins)
  for (const formula of CN_COMPOUND_FORMULAS) {
    for (const pattern of formula.patterns) {
      const p = normalizeBasic(pattern);
      // Avoid matching "泰诺" inside "泰诺林"
      const idx = normalized.indexOf(p);
      if (idx === -1) continue;
      if (p === '泰诺' && normalized.slice(idx, idx + 3) === '泰诺林') continue;
      hits.push({ start: idx, end: idx + p.length, label: pattern, compound: formula });
    }
  }

  // 2. Single-ingredient aliases (skip single-char mineral names to avoid false positives like "铁定"/"锌")
  const aliasKeys = Object.keys(CN_DRUG_ALIASES)
    .filter((k) => k.length >= 2 && (hasCjk(k) || k.length >= 4))
    .sort((a, b) => b.length - a.length);
  for (const alias of aliasKeys) {
    const idx = normalized.indexOf(alias);
    if (idx === -1) continue;
    hits.push({ start: idx, end: idx + alias.length, label: alias, inn: CN_DRUG_ALIASES[alias] });
  }

  // Resolve overlapping spans: prefer longer span, then earlier position
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const selected: typeof hits = [];
  for (const candidate of hits) {
    const overlaps = selected.some((kept) => !(candidate.end <= kept.start || candidate.start >= kept.end));
    if (overlaps) continue;
    selected.push(candidate);
  }
  selected.sort((a, b) => a.start - b.start);
  return selected.slice(0, 6).map(({ label, inn, compound }) => ({
    label,
    ...(inn ? { inn } : {}),
    ...(compound ? { compound } : {}),
  }));
}
