import { FormExtensionAbility, formBindingData, formProvider } from '@kit.FormKit';
import { storedSessionCard } from './SessionCardData';

export default class SessionFormAbility extends FormExtensionAbility {
  onAddForm(): formBindingData.FormBindingData {
    return storedSessionCard(this.context.filesDir);
  }

  onUpdateForm(formId: string): void {
    void formProvider.updateForm(formId, this.onAddForm()).catch((): void => {});
  }
}
