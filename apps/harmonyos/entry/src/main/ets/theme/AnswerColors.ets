// The colors a request is answered in. Green lets it happen and red stops it, whatever the theme,
// so a theme cannot turn one into the other.

export interface AnswerColors {
  allowInk: string;
  allowFill: string;
  allowEdge: string;
  denyInk: string;
  denyFill: string;
  riskInk: string;
  riskFill: string;
  destroyFill: string;
  destroyTag: string;
  destroyEdge: string;
  /** The ground of what a request asks for. */
  askFill: string;
  /** A drawer that holds one thing to decide or pick from rather than cards. */
  panel: string;
}

const LIGHT: AnswerColors = {
  allowInk: '#12662F',
  allowFill: '#3322A05A',
  allowEdge: '#8C22A05A',
  denyInk: '#C4332E',
  denyFill: '#21DC3F3A',
  riskInk: '#8A6000',
  riskFill: '#29E5A000',
  destroyFill: '#0FDC3F3A',
  destroyTag: '#29DC3F3A',
  destroyEdge: '#47DC3F3A',
  askFill: '#0B000000',
  panel: '#FFFFFF',
};

const DARK: AnswerColors = {
  allowInk: '#6BD694',
  allowFill: '#473FBF86',
  allowEdge: '#8C3FBF86',
  denyInk: '#FF7B72',
  denyFill: '#3DE5534B',
  riskInk: '#E0A92E',
  riskFill: '#38E0A92E',
  destroyFill: '#1FE5534B',
  destroyTag: '#38E5534B',
  destroyEdge: '#47E5534B',
  askFill: '#0BFFFFFF',
  panel: '#222225',
};

export function answerColors(isDark: boolean): AnswerColors {
  return isDark ? DARK : LIGHT;
}
