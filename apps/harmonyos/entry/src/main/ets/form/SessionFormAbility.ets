import { FormExtensionAbility, formBindingData, formProvider, formInfo } from '@kit.FormKit';
import type { Want } from '@kit.AbilityKit';
import { storedSessionCard } from './SessionCardData';

export default class SessionFormAbility extends FormExtensionAbility {
  onAddForm(want: Want): formBindingData.FormBindingData {
    const name = want.parameters?.[formInfo.FormParam.NAME_KEY] as string;
    return storedSessionCard(this.context.filesDir, name);
  }

  async onUpdateForm(formId: string): Promise<void> {
    try {
      const forms = await formProvider.getPublishedRunningFormInfos();
      for (const form of forms) {
        if (form.formId === formId) {
          await formProvider.updateForm(formId, storedSessionCard(this.context.filesDir, form.formName));
          return;
        }
      }
    } catch { /* The form may have been removed. */ }
  }
}
