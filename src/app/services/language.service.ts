import { DOCUMENT } from '@angular/common';
import { Injectable, Signal, effect, inject, signal } from '@angular/core';

export type AppLanguage = 'en' | 'he';

type TranslationKey = keyof typeof translations.en;

const LANGUAGE_STORAGE_KEY = 'ih2h-mentor-match-language';

const translations = {
  en: {
    forgotPassword: 'Forgot password?',
    passwordSetupTitle: 'Set your password',
    checkingPasswordLink: 'Checking your link…',
    invalidPasswordLink: 'This link has expired, is invalid, or has already been used. Request a new link.',
    requestNewPasswordLink: 'Send me a password link',
    passwordLinkUnavailable: 'We couldn’t check your link. Check your connection and try again.',
    recoveryIntro: 'Enter the email address you use for the mentor program.',
    recoveryRequested: 'If there is an account for that email address, you’ll receive a password link. Check your inbox and spam folder.',
    passwordSetupIntro: 'Choose a password for',
    newPassword: 'New password',
    confirmPassword: 'Confirm password',
    showPasswords: 'Show passwords',
    hidePasswords: 'Hide passwords',
    passwordLengthRule: 'At least 8 characters',
    passwordLowercaseRule: 'One lowercase English letter',
    passwordDigitRule: 'One digit',
    passwordMatchRule: 'Passwords match',
    savePassword: 'Save password',
    passwordSetupComplete: 'Your password is ready. Sign in to continue.',
    redirectingToLogin: 'Taking you to login…',
    goToLogin: 'Go to login',
    passwordSetupSignOutRetry: 'Your password is saved. Select Go to login to retry signing out of the current session.',
    passwordSaveFailed: 'We couldn’t finish. Please try again.',
    passwordPolicyRejected: 'This password doesn’t meet the account’s password requirements.',
    recoveryRequestFailed: 'We couldn’t process your request. Try again later.',
    adminCohort: 'Cohort',
    adminCohortStats: 'Cohort statistics',
    adminAllCohorts: 'All cohorts',
    adminUnspecifiedCohort: 'Unspecified',
    adminAccountCreated: 'Account created',
    adminTotalMentees: 'Total mentees',
    adminLoggedIn: 'Logged in',
    adminSelected: 'Selected',
    adminAssigned: 'Assigned',
    adminFirstLogin: 'First observed login',
    adminFirstSelection: 'First observed selection',
    adminFirstEventNote: 'First observed dates reflect events recorded since tracking began. Earlier first events may be unknown.',
    signInToViewMatches: 'Sign in to view your mentor matches',
    email: 'Email',
    password: 'Password',
    signIn: 'Sign in',
    signingIn: 'Signing in...',
    signingYouIn: 'Signing you in…',
    emailAndPasswordRequired: 'Email and password are required.',
    invalidEmailOrPassword: 'Invalid email or password.',
    invalidEmailAddress: 'Invalid email address.',
    tooManyAttempts: 'Too many attempts. Try again later.',
    loginFailed: 'Login failed.',
    logout: 'Logout',
    couldNotLoadMatches: 'We couldn’t load your mentor matches.',
    pleaseTryAgain: 'Please try again.',
    tryAgain: 'Try again',
    close: 'Close',
    cancel: 'Cancel',
    confirm: 'Confirm',
    yourMentorMatches: 'Your mentor matches',
    matchesIntro: 'We found {count} thoughtful mentor recommendations for you.',
    matchesIntroSecondLine: 'Take your time and choose what feels right.',
    mentorMatchPosition: 'Mentor match {current} of {total}',
    topPick: 'Top pick',
    pick: '#{rank} pick',
    match: 'match',
    of: 'of',
    aboutMentor: 'About {name}',
    professionalBackground: 'Professional background',
    whyGoodFit: 'Why this may be a good fit for you',
    areasOfConnection: 'Areas of connection',
    viewMatchReason: 'View match reason',
    showLess: 'Show less',
    viewFullProfile: 'View full profile',
    passed: 'Passed ✓',
    notInterested: 'Not interested',
    feedbackActionLimit: 'You can change your Not interested choice up to 5 times.',
    notRightFit: 'Not the right fit',
    interestedSelected: 'Interested ✓',
    interested: 'Interested',
    selected: 'Selected ✓',
    likeToConnect: "I'd like to connect",
    confirmMentorHeading: 'Confirm your mentor',
    confirmMentorSelection: 'This selection is final. Once you confirm, you won’t be able to choose a different mentor.',
    selecting: 'Selecting...',
    selectionSaved: 'Your mentor selection has been saved!',
    selectionNextSteps: 'The mentoring program team will coordinate the introduction and contact you with the details.',
    myMentor: 'My Mentor',
    myMentee: 'My Mentee',
    yourMentee: 'Your mentee',
    viewMyMentor: 'View my mentor',
    yourSelectedMentor: 'Your selected mentor',
    mentorJourneyHeading: 'Your journey begins',
    mentorJourneyMessage: "We're looking forward to connecting you with your mentor. Our team is taking care of the next steps.",
    mentorInvitationHeading: 'One step closer',
    mentorInvitationMessage: "We've reached out to your mentor and look forward to bringing you together.",
    mentorConnectionHeading: 'A new connection awaits',
    mentorConnectionMessage: 'Your mentor has joined the portal. We look forward to helping you get to know each other and build a meaningful connection, at your own pace.',
    preparingMyMentor: 'Loading your selected mentor…',
    selectedMentorProfileUnavailable: 'Your selection is saved. We couldn’t load your mentor’s profile.',
    unavailable: 'This mentor is no longer available. Please choose another mentor.',
    alreadySelected: 'Your final mentor selection has already been saved.',
    error: 'We couldn’t save your selection. Please try again.',
    choiceNote: 'You can review all matches before making your final choice.',
    matchNavigation: 'Match navigation',
    mentorMatchNavigation: 'Mentor match navigation',
    previousMentorMatch: 'Previous mentor match',
    nextMentorMatch: 'Next mentor match',
    showMentorMatch: 'Show mentor match {number}',
    matchesNotReady: 'Your mentor matches aren’t ready yet.',
    preparingMatches: 'Preparing your mentor matches...',
    loadingMentorProfile: 'Loading your mentor profile...',
    loadingMenteeProfile: 'Loading your mentee profile...',
    loadingProfile: 'Loading your profile...',
    signingYouOut: 'Signing you out…',
    languageSwitcher: 'Language',
    english: 'EN',
    hebrew: 'עברית'
  },
  he: {
    forgotPassword: 'שכחת סיסמה?',
    passwordSetupTitle: 'הגדרת סיסמה',
    checkingPasswordLink: 'בודקים את הקישור…',
    invalidPasswordLink: 'הקישור אינו תקין, פג תוקף או שכבר נעשה בו שימוש. אפשר לבקש קישור חדש.',
    requestNewPasswordLink: 'שליחת קישור להגדרת סיסמה',
    passwordLinkUnavailable: 'לא הצלחנו לבדוק את הקישור. יש לבדוק את החיבור ולנסות שוב.',
    recoveryIntro: 'יש להזין את כתובת האימייל המשויכת לתוכנית המנטורינג.',
    recoveryRequested: 'אם קיים חשבון עם כתובת האימייל הזו, יישלח קישור להגדרת סיסמה. כדאי לבדוק גם את תיקיית הספאם.',
    passwordSetupIntro: 'בחירת סיסמה עבור',
    newPassword: 'סיסמה חדשה',
    confirmPassword: 'אימות סיסמה',
    showPasswords: 'הצגת סיסמאות',
    hidePasswords: 'הסתרת סיסמאות',
    passwordLengthRule: 'לפחות 8 תווים',
    passwordLowercaseRule: 'אות אנגלית קטנה אחת',
    passwordDigitRule: 'ספרה אחת',
    passwordMatchRule: 'הסיסמאות תואמות',
    savePassword: 'שמירת סיסמה',
    passwordSetupComplete: 'הסיסמה נשמרה. אפשר להתחבר ולהמשיך.',
    redirectingToLogin: 'מעבר למסך ההתחברות…',
    goToLogin: 'מעבר להתחברות',
    passwordSetupSignOutRetry: 'הסיסמה נשמרה. לחצו על מעבר להתחברות כדי לנסות שוב לצאת מהחשבון הנוכחי.',
    passwordSaveFailed: 'לא הצלחנו להשלים את הפעולה. אפשר לנסות שוב.',
    passwordPolicyRejected: 'הסיסמה אינה עומדת בדרישות הסיסמה של החשבון.',
    recoveryRequestFailed: 'לא הצלחנו לטפל בבקשה. אפשר לנסות שוב מאוחר יותר.',
    adminCohort: 'מחזור',
    adminCohortStats: 'נתונים לפי מחזור',
    adminAllCohorts: 'כל המחזורים',
    adminUnspecifiedCohort: 'לא צוין',
    adminAccountCreated: 'תאריך יצירת החשבון',
    adminTotalMentees: 'סך החניכים',
    adminLoggedIn: 'התחברו',
    adminSelected: 'בחרו מנטור',
    adminAssigned: 'שובצו',
    adminFirstLogin: 'התחברות ראשונה שתועדה',
    adminFirstSelection: 'בחירה ראשונה שתועדה',
    adminFirstEventNote: 'התאריכים הראשונים שתועדו משקפים אירועים מתחילת המעקב. ייתכן שמועדי האירועים הראשונים בפועל אינם ידועים.',
    signInToViewMatches: 'התחברו כדי לצפות בהתאמות המנטורים שלכם',
    email: 'אימייל',
    password: 'סיסמה',
    signIn: 'התחברות',
    signingIn: 'מתחברים...',
    signingYouIn: 'מחברים אותך…',
    emailAndPasswordRequired: 'יש להזין אימייל וסיסמה.',
    invalidEmailOrPassword: 'האימייל או הסיסמה אינם נכונים.',
    invalidEmailAddress: 'כתובת האימייל אינה תקינה.',
    tooManyAttempts: 'בוצעו יותר מדי ניסיונות. נסו שוב מאוחר יותר.',
    loginFailed: 'ההתחברות נכשלה.',
    logout: 'התנתקות',
    couldNotLoadMatches: 'לא הצלחנו לטעון את התאמות המנטורים שלך.',
    pleaseTryAgain: 'נסו שוב.',
    tryAgain: 'נסו שוב',
    close: 'סגור',
    cancel: 'ביטול',
    confirm: 'אישור',
    yourMentorMatches: 'התאמות המנטורים שלך',
    matchesIntro: 'מצאנו עבורך {count} המלצות מתאימות למנטורים.',
    matchesIntroSecondLine: 'קחו את הזמן ובחרו את מה שמרגיש נכון.',
    mentorMatchPosition: 'התאמת מנטור {current} מתוך {total}',
    topPick: 'ההתאמה המובילה',
    pick: 'התאמה #{rank}',
    match: 'התאמה',
    of: 'מתוך',
    aboutMentor: 'קצת על {name}',
    professionalBackground: 'רקע מקצועי',
    whyGoodFit: 'למה זו עשויה להיות התאמה טובה עבורך',
    areasOfConnection: 'תחומי חיבור',
    viewMatchReason: 'הצג סיבת התאמה',
    showLess: 'הצג פחות',
    viewFullProfile: 'הצג פרופיל מלא',
    passed: 'לא מתאים ✓',
    notInterested: 'לא מעוניין',
    feedbackActionLimit: 'אפשר לשנות את בחירת "לא מעוניין" עד 5 פעמים.',
    notRightFit: 'לא מתאים לי',
    interestedSelected: 'מעוניין/ת ✓',
    interested: 'מעוניין/ת',
    selected: 'נבחר/ה ✓',
    likeToConnect: 'אשמח להתחבר',
    confirmMentorHeading: 'אישור בחירת המנטור',
    confirmMentorSelection: 'הבחירה סופית. לאחר האישור לא יהיה אפשר לבחור מנטור אחר.',
    selecting: 'מבצע בחירה...',
    selectionSaved: 'בחירת המנטור שלך נקלטה בהצלחה!',
    selectionNextSteps: 'צוות תוכנית המנטורים יתאם את ההיכרות וייצור איתך קשר עם הפרטים.',
    myMentor: 'המנטור שלי',
    myMentee: 'המנטי שלי',
    yourMentee: 'המנטי שלך',
    viewMyMentor: 'למנטור שלי',
    yourSelectedMentor: 'המנטור שבחרת',
    mentorJourneyHeading: 'המסע שלך מתחיל',
    mentorJourneyMessage: 'אנחנו מצפים לחבר אותך למנטור שלך. הצוות שלנו דואג לצעדים הבאים.',
    mentorInvitationHeading: 'עוד צעד לקראת ההיכרות',
    mentorInvitationMessage: 'פנינו למנטור שלך, ואנחנו מצפים לעזור לכם להכיר.',
    mentorConnectionHeading: 'חיבור חדש בפתח',
    mentorConnectionMessage: 'המנטור שלך הצטרף לפורטל. נשמח לעזור לכם להכיר ולבנות קשר משמעותי, בקצב שמתאים לכם.',
    preparingMyMentor: 'טוענים את פרטי המנטור שבחרת…',
    selectedMentorProfileUnavailable: 'הבחירה שלך נשמרה. לא הצלחנו לטעון את פרופיל המנטור.',
    unavailable: 'המנטור הזה אינו זמין עוד. אנא בחרו מנטור אחר.',
    alreadySelected: 'בחירת המנטור הסופית שלכם כבר נשמרה.',
    error: 'לא הצלחנו לשמור את הבחירה. אנא נסו שוב.',
    choiceNote: 'אפשר לעבור על כל ההתאמות לפני קבלת ההחלטה הסופית.',
    matchNavigation: 'ניווט בין התאמות',
    mentorMatchNavigation: 'ניווט בין התאמות מנטורים',
    previousMentorMatch: 'התאמת המנטור הקודמת',
    nextMentorMatch: 'התאמת המנטור הבאה',
    showMentorMatch: 'הצגת התאמת מנטור {number}',
    matchesNotReady: 'ההתאמות שלך עדיין אינן מוכנות.',
    preparingMatches: 'מכינים את התאמות המנטורים שלך...',
    loadingMentorProfile: 'טוענים את פרופיל המנטור שלך...',
    loadingMenteeProfile: 'טוענים את פרופיל המנטי שלך...',
    loadingProfile: 'טוענים את הפרופיל שלך...',
    signingYouOut: 'מנתקים אותך…',
    languageSwitcher: 'שפה',
    english: 'EN',
    hebrew: 'עברית'
  }
} as const;

@Injectable({ providedIn: 'root' })
export class LanguageService {
  private readonly document = inject(DOCUMENT);
  private readonly selectedLanguage = signal<AppLanguage>(this.getInitialLanguage());

  readonly language: Signal<AppLanguage> = this.selectedLanguage.asReadonly();

  constructor() {
    effect(() => {
      const language = this.language();
      this.document.documentElement.lang = language;
      this.document.documentElement.dir = language === 'he' ? 'rtl' : 'ltr';
    });
  }

  setLanguage(language: AppLanguage): void {
    this.selectedLanguage.set(language);

    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // Language detection still works when storage is unavailable.
    }
  }

  t(key: TranslationKey, params: Record<string, string | number> = {}): string {
    return Object.entries(params).reduce<string>(
      (text, [name, value]) => text.replace(`{${name}}`, String(value)),
      translations[this.language()][key]
    );
  }

  private getInitialLanguage(): AppLanguage {
    try {
      const storedLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);

      if (storedLanguage === 'en' || storedLanguage === 'he') {
        return storedLanguage;
      }
    } catch {
      // Use the browser's current language when local storage is unavailable.
    }

    const browserLanguage = typeof navigator === 'undefined'
      ? ''
      : (navigator.languages?.[0] ?? navigator.language ?? '');

    return browserLanguage.toLowerCase().startsWith('he') ? 'he' : 'en';
  }
}
