import { FormExtensionAbility, formBindingData, formProvider, formInfo } from '@kit.FormKit';
import type { Want } from '@kit.AbilityKit';
import { removeSelection, storedSessionCard } from './SessionCardData';

export default class SessionFormAbility extends FormExtensionAbility {
  onAddForm(want: Want): formBindingData.FormBindingData {
    const name = want.parameters?.[formInfo.FormParam.NAME_KEY] as string;
    const dimension = want.parameters?.[formInfo.FormParam.DIMENSION_KEY] as number;
    const id = want.parameters?.[formInfo.FormParam.IDENTITY_KEY] as string;
    return storedSessionCard(this.context.filesDir, name, dimension, this.context.config.fontSizeScale, id);
  }

  onRemoveForm(formId: string): void {
    removeSelection(this.context.filesDir, formId);
  }

  async onUpdateForm(formId: string): Promise<void> {
    try {
      const forms = await formProvider.getPublishedRunningFormInfos();
      for (const form of forms) {
        if (form.formId === formId) {
          await formProvider.updateForm(formId, storedSessionCard(this.context.filesDir, form.formName,
            form.dimension, this.context.config.fontSizeScale, formId));
          return;
        }
      }
    } catch { /* The form may have been removed. */ }
  }
}
