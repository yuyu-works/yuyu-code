import type { BoardStatus } from '@yuyu/kit';
import type { AppLanguage } from '../theme/Strings';
import { stringsFor } from '../theme/Strings';

export function boardStatusLabel(status: BoardStatus, language: AppLanguage, onBoard: boolean = false): string {
  const words = stringsFor(language);
  if (status === 'connecting') return onBoard ? words.connecting : words.connecting.replace(/…$/, '');
  if (status === 'updating') return words.homeUpdating;
  if (status === 'live') return '';
  if (onBoard) return language === 'zh-CN' ? '连接中断，重新连接后会自动刷新看板。' : 'Disconnected. The board will update on reconnect.';
  return language === 'zh-CN' ? '连接中断' : 'Disconnected';
}
