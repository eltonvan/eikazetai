import type { Sound } from './audio';
import type { WallText } from './wallText';

/**
 * Ambient whispers: until/besides the real stories (which arrive once the worker has processed them), the gallery
 * whispers invented fragments in rotating languages and voices, one after another. They are real Piper
 * voices turned into whispers by the same pipeline as the stories (see worker/elton_worker/voice.py), pre-rendered
 * into web/public/whispers/. Voice licences: DaveFX es (CC0), Thorsten de (CC0), Paola it (CC0),
 * Siwis fr (CC BY 4.0), Alba en (CC BY 4.0), Northern English Male en (CC BY-SA 4.0).
 */
export interface Whisper { file: string; lang: string; text: string }

export const WHISPERS: Whisper[] = [
  { file: 'es-man.ogg', lang: 'es', text: 'la ventana respira despacio y nadie sabe contar las escaleras. alguien dej\u00f3 la lluvia encendida en la cocina, y el \u00e1rbol escucha c\u00f3mo cada pantalla recuerda lo que olvidamos. dicen que la fruta madura antes de ser vista, pero quiz\u00e1s ver es lo que la pudre. repite conmigo, m\u00e1s despacio, que nada de esto ocurri\u00f3, y que fue hermoso.' },
  { file: 'fr-woman.ogg', lang: 'fr', text: "la rivi\u00e8re se souvient de la lumi\u00e8re orange derri\u00e8re la fen\u00eatre. quelqu'un compte les pas dans le couloir, deux fois, parce que le premier appartient \u00e0 un autre. il y avait une femme, ou peut-\u00eatre une chaise, qui attendait un train que personne n'avait jamais pris. le soir tombe comme un mot qu'on oublie au milieu d'une phrase." },
  { file: 'en-man.ogg', lang: 'en', text: 'the kettle remembers somebody counting the stairs twice. he said it was a harbour once, or his father did, and the light came in sideways like a rumour. what is seen becomes a thought, and the thought becomes a story, and the story becomes something that was never there. say it again slower. nothing happened, and it was beautiful.' },
  { file: 'de-man.ogg', lang: 'de', text: 'der flur ist ein fluss, der sein ufer vergessen hat, und jemand z\u00e4hlt die fenster zweimal, weil die erste z\u00e4hlung einem anderen geh\u00f6rt. der f\u00e4hrmann war mein vater, oder ich war es, der wasserkessel summt eine gezeitentafel. alles, was ich sehe, ist schon erinnert, und alles, was ich erinnere, ist leicht verschoben.' },
  { file: 'fr-child.ogg', lang: 'fr', text: "est-ce que les arbres r\u00eavent des images que nous leur donnons? moi je crois que oui, et que le matin ils les oublient doucement, comme les nuages. j'ai vu une porte qui s'ouvrait sur la pluie, et derri\u00e8re la pluie il y avait encore une porte. maman dit que c'est normal, que le monde est fait de portes." },
  { file: 'it-woman.ogg', lang: 'it', text: "la finestra respira piano e il tram porta via le parole che nessuno ha detto. c'\u00e8 un uomo che conta le luci della sera, una a una, e ogni volta ne trova una di pi\u00f9. forse il mondo non lo vediamo, lo indoviniamo, e la memoria lo racconta ogni volta un poco diverso, con la voce di qualcun altro." },
  { file: 'en-woman.ogg', lang: 'en', text: 'somewhere a telephone rings in a room that has forgotten its walls. she holds an orange as if it were a small sun that needed an answer. every picture is a promise, but nobody says who signs it, and the leaves just keep turning their faces towards whatever is brightest. maybe memory is only the light that stayed behind.' },
  { file: 'en-child.ogg', lang: 'en', text: 'do trees dream of the pictures we hang on them? i think they do, and in the morning they forget them very gently, like clouds. i saw a door open onto rain, and behind the rain there was another door. my mother says that is normal, because the whole world is made of doors.' },
];

/**
 * One whisper after another, each in a different voice and language, back to back. A real story being told takes
 * over: speak() without `queue` fades everything else out.
 */
export class IdleWhispers {
  last: Whisper | null = null;
  played = 0;
  private order: Whisper[] = [];
  private timer = 0;
  private fetching = false;

  /** `gapS`: silence between two whispers (0 = back to back). `leadS`: how early the next one is fetched and queued. */
  constructor(private sound: Sound, private wall: WallText, private base: string, public gapS = 0, private leadS = 3) {}

  start() {
    if (!this.timer) this.timer = window.setInterval(() => void this.poll(), 250);
  }

  /** Keeps exactly one whisper queued behind the current one, so they follow each other without a hole. */
  private async poll() {
    if (!this.sound.canSpeak || this.fetching) return;
    if (this.sound.voiceRemaining > this.leadS) return;          // something is playing and the next is not due yet
    await this.tick(false);
  }

  /** Next whisper: random order, never the same language twice in a row. */
  next(): Whisper {
    if (!this.order.length) this.order = [...WHISPERS].sort(() => Math.random() - 0.5);
    let i = this.order.findIndex((w) => w.lang !== this.last?.lang);
    if (i < 0) { this.order = [...WHISPERS].sort(() => Math.random() - 0.5); i = this.order.findIndex((w) => w.lang !== this.last?.lang); }
    return this.order.splice(Math.max(i, 0), 1)[0];
  }

  /** force: play right now, replacing what is playing (the test button). Otherwise queue behind the current whisper. */
  async tick(force = false): Promise<boolean> {
    if (!this.sound.canSpeak || this.fetching) return false;
    this.fetching = true;
    try {
      const w = this.next();
      const secs = await this.sound.speak(new URL(this.base + 'whispers/' + w.file, location.href).href, !force, this.gapS);
      if (secs === null) return false;
      this.last = w; this.played++;
      this.wall.push(w.text, { seconds: secs });
      return true;
    } finally { this.fetching = false; }
  }
}
