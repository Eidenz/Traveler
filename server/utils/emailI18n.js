// server/utils/emailI18n.js
// Wording of emails that is assembled in code rather than in a template:
// subjects, role names, fallbacks, weather. The templates themselves live in
// email-templates/ (English) and email-templates/<language>/ (translations).

const SUPPORTED_LANGUAGES = ['en', 'fr'];

/** 'fr-FR' -> 'fr'; anything unknown or empty -> 'en'. */
const normalizeLanguage = (value) => {
  const base = String(value || '').toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
};

const STRINGS = {
  en: {
    'subject.reset': 'Reset Your Traveler Password',
    'subject.verify': 'Confirm your email address for Traveler',
    'subject.invitation': '{{owner}} shared the trip "{{trip}}" with you!',
    'subject.reminder': 'Reminder: Your trip to {{trip}} starts tomorrow!',
    'subject.digestOne': 'Update on trip "{{trip}}": {{what}}',
    'subject.digestMany': '{{count}} updates on trip "{{trip}}"',
    'added.activity': 'New activity added',
    'added.transportation': 'New transport added',
    'added.lodging': 'New lodging added',
    'added.checklist': 'New checklist added',
    'role.editor': 'Editor',
    'role.viewer': 'Viewer',
    'role.editorDescription': 'Can edit trip details',
    'role.viewerDescription': 'Can only view trip details',
    'unknownDestination': 'Unknown Destination',
    'notAvailable': 'N/A',
    'time.morning': 'Morning',
    'time.afternoon': 'Afternoon',
    'time.anytime': 'Anytime',
    'and': 'and',
  },
  fr: {
    'subject.reset': 'Réinitialisez votre mot de passe Traveler',
    'subject.verify': 'Confirmez votre adresse e-mail pour Traveler',
    'subject.invitation': '{{owner}} a partagé le voyage « {{trip}} » avec vous !',
    'subject.reminder': 'Rappel : votre voyage « {{trip}} » commence demain !',
    'subject.digestOne': 'Du nouveau sur le voyage « {{trip}} » : {{what}}',
    'subject.digestMany': '{{count}} nouveautés sur le voyage « {{trip}} »',
    'added.activity': 'nouvelle activité',
    'added.transportation': 'nouveau transport',
    'added.lodging': 'nouvel hébergement',
    'added.checklist': 'nouvelle checklist',
    'role.editor': 'Éditeur',
    'role.viewer': 'Lecteur',
    'role.editorDescription': 'Peut modifier le voyage',
    'role.viewerDescription': 'Peut seulement consulter le voyage',
    'unknownDestination': 'Destination inconnue',
    'notAvailable': 'N/D',
    'time.morning': 'Matin',
    'time.afternoon': 'Après-midi',
    'time.anytime': 'À tout moment',
    'and': 'et',
  },
};

// Weather wording by WMO code (utils/weatherService.js has the English and
// the icons)
const WEATHER_FR = {
  0: 'Ciel dégagé', 1: 'Plutôt dégagé', 2: 'Partiellement nuageux', 3: 'Couvert',
  45: 'Brouillard', 48: 'Brouillard givrant',
  51: 'Bruine légère', 53: 'Bruine modérée', 55: 'Bruine dense',
  56: 'Bruine verglaçante légère', 57: 'Bruine verglaçante dense',
  61: 'Pluie faible', 63: 'Pluie modérée', 65: 'Forte pluie',
  66: 'Pluie verglaçante légère', 67: 'Forte pluie verglaçante',
  71: 'Neige faible', 73: 'Neige modérée', 75: 'Fortes chutes de neige', 77: 'Neige en grains',
  80: 'Averses faibles', 81: 'Averses modérées', 82: 'Averses violentes',
  85: 'Averses de neige faibles', 86: 'Fortes averses de neige',
  95: 'Orage', 96: 'Orage avec grêle légère', 99: 'Orage avec forte grêle',
};

/** A string in the given language, with {{name}} placeholders filled in. */
const tr = (language, key, vars = {}) => {
  const lang = normalizeLanguage(language);
  const template = STRINGS[lang][key] ?? STRINGS.en[key] ?? key;
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => (vars[name] ?? ''));
};

// Transport types are stored as the English word the item form saves
const TRANSPORT_FR = {
  Flight: 'Vol', Train: 'Train', Bus: 'Bus', Car: 'Voiture', Ferry: 'Ferry', Other: 'Autre',
};

/** A stored transport type ('Flight') in the given language (as stored when unknown). */
const transportType = (language, type) => {
  if (!type) return '';
  const name = String(type);
  const known = name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
  return (normalizeLanguage(language) === 'fr' && TRANSPORT_FR[known]) || name;
};

/** Weather condition text for a WMO code (falls back to the English given). */
const weatherText = (language, code, english) =>
  (normalizeLanguage(language) === 'fr' && WEATHER_FR[code]) || english;

module.exports = { SUPPORTED_LANGUAGES, normalizeLanguage, tr, weatherText, transportType };
