import { AppLockPanel } from '../components/AppLockOverlay';
import { securityLock } from '../state/SecurityLockStore';

@Entry
@Component
struct AppLock {
  onBackPress(): boolean {
    securityLock.cancelAuthentication();
    return true;
  }

  build() {
    Stack() {
      AppLockPanel();
    }
    .width('100%')
    .height('100%');
  }
}
