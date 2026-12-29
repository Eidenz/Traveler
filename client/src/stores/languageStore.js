// client/src/stores/languageStore.js
import { create } from 'zustand';
import i18n from '../i18n';
import { reportLanguageChoice } from '../utils/languageSync';

const useLanguageStore = create((set) => ({
  // What i18n actually resolved to ('fr', not 'fr-FR')
  language: i18n.resolvedLanguage || 'en',
  
  setLanguage: (language) => {
    i18n.changeLanguage(language);
    localStorage.setItem('language', language);
    set({ language });
    // Emails follow the language picked here
    reportLanguageChoice(language);
  }
}));

// Stay in step however the language changes
i18n.on('languageChanged', () => {
  useLanguageStore.setState({ language: i18n.resolvedLanguage || 'en' });
});

export default useLanguageStore;