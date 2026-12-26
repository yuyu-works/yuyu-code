import { FormExtensionAbility, formBindingData, formProvider } from '@kit.FormKit'

export default class SessionFormAbility extends FormExtensionAbility {
  onAddForm(): formBindingData.FormBindingData {
    return formBindingData.createFormBindingData({ status: 'Waiting' })
  }

  onFormEvent(formId: string): void {
    formProvider.updateForm(formId, formBindingData.createFormBindingData({ status: 'Running' }))
  }
}
