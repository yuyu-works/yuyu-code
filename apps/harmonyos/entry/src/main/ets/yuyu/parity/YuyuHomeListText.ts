export interface HomeListWords {
  settings: string;
  maximum: string;
  shortened: string;
  note: string;
}

const zh: HomeListWords = {
  settings: '首页的会话', maximum: '展开时最多显示', shortened: '收短后显示',
  note: '一个 Bot、一个项目在首页列几个，其余的收在最后一叠。等你处理的没列进来时，会多列一个。',
};

const en: HomeListWords = {
  settings: 'Sessions on Home', maximum: 'Show at most', shortened: 'Show when shortened',
  note: 'How many each Bot or project lists on Home. The rest go into the last stack. ' +
    'If none of the listed ones needs you, one that does is added.',
};

export function homeListWords(language: string): HomeListWords {
  return language === 'zh-CN' ? zh : en;
}

export function homeCountLabel(language: string, value: number): string {
  return language === 'zh-CN' ? value + ' 个' : String(value);
}
