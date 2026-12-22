import type { InkLanguage } from './inkRecognition'

/**
 * Short lines to write by hand in GlyphenWerk. Together the first eight of a language hold every letter, the capitals that
 * look like their small letter, and digits, so few lines already show how somebody writes.
 */
export const INK_TEACH_PROMPTS: Record<InkLanguage, readonly string[]> = {
  de: [
    'Jeder wackere Bayer vertilgt bequem',
    'zwei Pfund Kalbshaxen und Grüße',
    'Quark, Öl und Äpfel für 12 Franken',
    'Wir üben am Montag um 9 Uhr',
    'Der Fuchs springt über den Zaun',
    'Viele Vögel ziehen nach Süden',
    'Kapitel 3 lesen, Seite 47 bis 56',
    'Schöne Ferien und viel Spaß!',
    'Das Wetter wird morgen besser',
    'Zum Schluss prüfen wir die Lösung',
    'Im Physikzimmer brennt noch Licht',
    'Xaver kauft 28 Hefte und Stifte',
    'Unsere Klasse plant ein Projekt',
    'Ohne Wasser wächst keine Pflanze',
    'Clara spielt Cello und Klavier',
    'Wo liegt die Quelle des Rheins?',
  ],
  en: [
    'The quick brown fox jumps over',
    'the lazy dog and runs away',
    'Pack my box with five dozen jugs',
    'We meet on Monday at 9 o\'clock',
    'Zoe quickly fixed 12 old bikes',
    'Chapter 3, pages 47 to 56',
    'Water boils at a high temperature',
    'Please check your answers twice',
    'Our class is planning a project',
    'Various kinds of birds fly south',
    'Some questions are very simple',
    'Keep the window open, please',
    'Julia wrote 8 letters yesterday',
    'What is the cause of the war?',
    'Every exam starts with a plan',
    'Good luck and have a nice week!',
  ],
}
