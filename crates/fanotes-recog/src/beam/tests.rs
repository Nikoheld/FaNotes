use super::*;

fn words(alphabet: &[char]) -> Words<'_> {
    Words {
        alphabet,
        lexicon: &(),
    }
}

#[test]
fn a_greedy_period_replaces_a_comma_only_before_a_capital() {
    let alphabet: Vec<char> = "abcABC178., ".chars().collect();
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    let symbols = |text: &str| text.chars().map(index).collect::<Vec<_>>();
    let decoder = words(&alphabet);
    assert_eq!(
        reconcile_sentence_marks(&symbols("a, B"), &symbols("a. C"), &decoder),
        symbols("a. B")
    );
    assert_eq!(
        reconcile_sentence_marks(&symbols("a, b"), &symbols("a. c"), &decoder),
        symbols("a, b")
    );
    assert_eq!(
        reconcile_sentence_marks(&symbols("1, 7"), &symbols("1. 8"), &decoder),
        symbols("1, 7")
    );
}

#[test]
fn an_unknown_word_takes_its_only_dictionary_neighbor() {
    let alphabet: Vec<char> = "abcdex".chars().collect();
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    struct Known;
    impl Lexicon for Known {
        fn contains(&self, word: &str) -> bool {
            word == "abcde"
        }
    }
    let decoder = Words {
        alphabet: &alphabet,
        lexicon: &Known,
    };
    let slip = ['a', 'b', 'x', 'd', 'e'].map(index);
    assert_eq!(
        corrected_run(&slip, &decoder, &Known, &[]),
        ['a', 'b', 'c', 'd', 'e'].map(index)
    );
    let known = ['a', 'b', 'c', 'd', 'e'].map(index);
    assert_eq!(corrected_run(&known, &decoder, &Known, &[]), known);
}

#[test]
fn a_dictionary_correction_keeps_a_written_eszett() {
    let mut alphabet: Vec<char> = "abcdeghinorstx".chars().collect();
    alphabet.push('ö');
    alphabet.push('ß');
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    let symbols = |text: &str| text.chars().map(index).collect::<Vec<_>>();
    struct German;
    impl Lexicon for German {
        fn contains(&self, word: &str) -> bool {
            matches!(word, "grosstechnischen" | "strasse" | "grosxxxx")
        }
    }
    let decoder = Words {
        alphabet: &alphabet,
        lexicon: &German,
    };
    assert_eq!(
        corrected_run(&symbols("größtechnischen"), &decoder, &German, &[]),
        symbols("großtechnischen"),
        "the ö→o edit is applied and ß stays"
    );
    assert_eq!(
        corrected_run(&symbols("straße"), &decoder, &German, &[]),
        symbols("straße"),
        "a folded dictionary hit keeps the written ß"
    );
    assert_eq!(
        corrected_run(&symbols("großxxxx"), &decoder, &German, &[]),
        symbols("großxxxx"),
        "an edit inside the ss expansion of ß is refused"
    );
}

#[test]
fn a_letter_the_pen_also_drew_is_not_deleted_for_the_dictionary() {
    let alphabet: Vec<char> = "agnst".chars().collect();
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    let symbols = |text: &str| text.chars().map(index).collect::<Vec<_>>();
    struct Gnats;
    impl Lexicon for Gnats {
        fn contains(&self, word: &str) -> bool {
            word == "gnats"
        }
    }
    let decoder = Words {
        alphabet: &alphabet,
        lexicon: &Gnats,
    };
    assert_eq!(
        corrected_run(&symbols("gnasts"), &decoder, &Gnats, &[]),
        symbols("gnats")
    );
    // g n a s t s — the first s is the one a deletion would drop, and the pen drew it.
    let support = [false, false, false, true, false, false];
    assert_eq!(
        corrected_run(&symbols("gnasts"), &decoder, &Gnats, &support),
        symbols("gnasts")
    );
}

#[test]
fn a_space_the_trace_does_not_have_joins_long_pieces_only() {
    let alphabet: Vec<char> = "abcdefghijklmnopqrstuvwxyz ".chars().collect();
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    let symbols = |text: &str| text.chars().map(index).collect::<Vec<_>>();
    struct KnownJoin;
    impl Lexicon for KnownJoin {
        fn contains(&self, word: &str) -> bool {
            word == "abcdefgh"
        }
    }
    let decoder = words(&alphabet);
    assert_eq!(
        drop_spaces_absent_from_trace(
            &symbols("abcd efgh"),
            "abcdefgh",
            &decoder,
            Some(&KnownJoin)
        ),
        symbols("abcdefgh")
    );
    assert_eq!(
        drop_spaces_absent_from_trace(&symbols("abcd efgh"), "abcdefgh", &decoder, None),
        symbols("abcd efgh"),
        "two known pieces are not joined when the word is not in the dictionary"
    );
    assert_eq!(
        drop_spaces_absent_from_trace(&symbols("abcd e"), "abcde", &decoder, Some(&KnownJoin)),
        symbols("abcd e")
    );
}

#[test]
fn capitals_join_when_the_trace_has_no_space() {
    let alphabet: Vec<char> = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz -"
        .chars()
        .collect();
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    let symbols = |text: &str| text.chars().map(index).collect::<Vec<_>>();
    let decoder = words(&alphabet);
    assert_eq!(
        drop_spaces_absent_from_trace(
            &symbols("PECK SNIFF long-lost"),
            "PECKSNAFF hong-lost",
            &decoder,
            None
        ),
        symbols("PECKSNIFF long-lost")
    );
    assert_eq!(
        drop_spaces_absent_from_trace(
            &symbols("DDD EEE FFF GGG"),
            "DDD EEE FFF GGG",
            &decoder,
            None
        ),
        symbols("DDD EEE FFF GGG"),
        "spaces the pen drew between capitals stay"
    );
    assert_eq!(
        drop_spaces_absent_from_trace(&symbols("PEcK SNIFF"), "PEcKSNIFF", &decoder, None),
        symbols("PEcK SNIFF"),
        "mixed case still needs a dictionary word"
    );
    assert_eq!(
        drop_spaces_absent_from_trace(&symbols("abcd efgh"), "abcdefgh", &decoder, None),
        symbols("abcd efgh")
    );
}

#[test]
fn a_word_the_trace_spells_joins_its_pieces() {
    let alphabet: Vec<char> = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz -."
        .chars()
        .collect();
    let index =
        |character: char| (alphabet.iter().position(|&item| item == character).unwrap() + 1) as u8;
    let symbols = |text: &str| text.chars().map(index).collect::<Vec<_>>();
    let decoder = words(&alphabet);
    assert_eq!(
        join_words_spelled_in_the_trace(&symbols("Natur denk-"), "Natuerdenk-", &decoder),
        symbols("Naturdenk-")
    );
    assert_eq!(
        join_words_spelled_in_the_trace(
            &symbols("Ich muss schlafen gehen."),
            "Ich muss schlufengehen.",
            &decoder
        ),
        symbols("Ich muss schlafen gehen."),
        "a different letter in the trace keeps the space"
    );
    assert_eq!(
        join_words_spelled_in_the_trace(
            &symbols("Ich werde bald sein."),
            "Ich werde bald sein.",
            &decoder
        ),
        symbols("Ich werde bald sein."),
        "a space in the trace stays"
    );
}

#[test]
fn a_traced_quote_replaces_a_period_when_the_next_character_matches() {
    assert_eq!(
        restore_quote_string("66 Erdkunde. Fairfax", "66 Erdkunde\" Fairfax"),
        "66 Erdkunde\" Fairfax"
    );
    assert_eq!(
        restore_quote_string("Rig-Veda\". Wadjih;", "Rig-Veds\". Wodjih;"),
        "Rig-Veda\". Wadjih;"
    );
    assert_eq!(
        restore_quote_string("By Trevor Williams. A move", "By Trevor Williams. A move"),
        "By Trevor Williams. A move"
    );
    assert_eq!(
        restore_quote_string(
            "Das Passwort ist \"Muiriel\".",
            "Dus Passwort ist \"Muiriel\","
        ),
        "Das Passwort ist \"Muiriel\"."
    );
}

#[test]
fn closer_digits_require_the_same_letters() {
    assert!(digit_trace_prefers(
        "über 19,7 Millionen",
        "über 11,7 Millionen",
        "über 117 Millionen"
    ));
    assert!(!digit_trace_prefers(
        "über 19,7 Millionen",
        "über 117 Millionen",
        "über 117 Millionen"
    ));
    assert!(!digit_trace_prefers("Jack daws", "Jackdaws", "Jackdaws"));
}

#[test]
fn one_unknown_letter_promotes_only_a_dictionary_word_of_the_same_case() {
    struct Known;
    impl Lexicon for Known {
        fn contains(&self, word: &str) -> bool {
            word == "sniff" || word == "veda" || word == "personen"
        }
    }
    assert!(promotes_one_unknown_letter(
        "PEcK SNAFF long-lost",
        "PEcK SNIFF long-lost",
        &Known
    ));
    assert!(promotes_one_unknown_letter(
        "Rig-Veds\".",
        "Rig-Veda\".",
        &Known
    ));
    assert!(!promotes_one_unknown_letter(
        "Rig-Veds\".",
        "Rig-VedA\".",
        &Known
    ));
    assert!(!promotes_one_unknown_letter(
        "über Personen",
        "über Paronen",
        &Known
    ));
}

#[test]
fn a_final_comma_can_become_a_period() {
    assert!(replaces_a_final_comma_with_a_period(
        "Ich finde keine Worte,",
        "Ich finde keine Worte."
    ));
    assert!(!replaces_a_final_comma_with_a_period(
        "Das liegt daran, dass du willst.",
        "Das liegt daran. dass du willst."
    ));
    assert!(!replaces_a_final_comma_with_a_period(
        "astounded Mirabeau,",
        "astounded Mirabeau,"
    ));
    assert!(replaces_a_quoted_final_comma_with_a_period(
        "Das Passwort ist \"Muiriel\",",
        "Das Passwort ist \"Muiriel\"."
    ));
    assert!(!replaces_a_quoted_final_comma_with_a_period(
        "astounded Mirabeau,",
        "astounded Mirabeau."
    ));
}

#[test]
fn one_traced_letter_is_put_back_when_the_word_is_long() {
    assert!(inserts_one_traced_letter(
        "Six piqued gnasts!",
        "Six piqued gmnasts!",
        "Six piqued gmnasts!"
    ));
    assert!(!inserts_one_traced_letter(
        "Six piqued gnasts!",
        "Six piqued gymnasts!",
        "Six piqued gmnasts!"
    ));
    assert!(!inserts_one_traced_letter(
        "Six piqued gnasts!",
        "Six piqued gmnasts!",
        "Six piqued gnasts!"
    ));
}

#[test]
fn short_function_words_swap_one_real_letter() {
    assert!(swaps_short_function_words(
        "Das wird sie enden.",
        "Das wird nie enden."
    ));
    assert!(!swaps_short_function_words(
        "Ich war in den Bergen.",
        "ich war in den Bergen."
    ));
    assert!(!swaps_short_function_words(
        "Ich finde heine Worte,",
        "Ich finde keine Worte,"
    ));
}

#[test]
fn a_content_word_yields_to_a_closed_class_word() {
    assert!(prefers_a_closed_class_word(
        "Ich finde heine Worte,",
        "Ich finde keine Worte,"
    ));
    assert!(!prefers_a_closed_class_word(
        "Das wird sie enden.",
        "Das wird nie enden."
    ));
    assert!(!prefers_a_closed_class_word("A move", "A mace"));
}

#[test]
fn a_doubled_final_letter_can_become_an_exclamation() {
    assert!(finishes_a_doubled_letter_with_a_bang(
        "zum Geburtstag, Muiriell",
        "zum Geburtstag, Muiriel!"
    ));
    assert!(!finishes_a_doubled_letter_with_a_bang(
        "zum Geburtstag, Muiriel",
        "zum Geburtstag, Muiriel!"
    ));
    assert!(!finishes_a_doubled_letter_with_a_bang("hello", "hell!"));
}

#[test]
fn a_trace_hyphen_is_restored_when_the_next_letter_matches() {
    assert_eq!(
        restore_hyphen_string("vocabulary Fifth-", "vocabulary -Fifth-"),
        "vocabulary -Fifth-"
    );
    assert_eq!(restore_hyphen_string("foobar", "foo-xyz"), "foobar");
    assert_eq!(
        restore_hyphen_string("already-there", "already-there"),
        "already-there"
    );
    assert_eq!(
        restore_parenthesis_string("2023 dann heißen.", "2023 dauen) heißen."),
        "2023 dann) heißen."
    );
    assert_eq!(
        restore_parenthesis_string("hello there", "hello) there"),
        "hello) there"
    );
    assert_eq!(restore_parenthesis_string("an an ", "an) an "), "an an ");
}

#[test]
fn a_short_word_grows_only_into_a_dictionary_word() {
    struct Known;
    impl Lexicon for Known {
        fn contains(&self, word: &str) -> bool {
            word == "jeder"
        }
    }
    assert!(inserts_into_a_short_word(
        "muss der selbst lernen.",
        "muss jeder selbst lernen.",
        &Known
    ));
    assert!(!inserts_into_a_short_word(
        "Marie luft statut",
        "Marine luft statut",
        &Known
    ));
    assert!(!inserts_into_a_short_word(
        "muss der selbst.",
        "muss jeder selbst,",
        &Known
    ));
}

#[test]
fn a_long_later_word_may_take_a_capital_from_a_close_reading() {
    assert!(capitalizes_a_long_later_word(
        "Das war ein böses kaninchen.",
        "Das war ein böses Kaninchen."
    ));
    assert!(!capitalizes_a_long_later_word(
        "Six piqued gnasts!",
        "Six piqued Gnasts!"
    ));
    assert!(!capitalizes_a_long_later_word(
        "kaninchen bleibt hier",
        "Kaninchen bleibt hier"
    ));
}

#[test]
fn one_apostrophe_is_kept_only_when_the_rest_of_the_line_matches() {
    assert!(inserts_one_apostrophe(
        "Guy's Perdyce My!",
        "Guy's Perdyce 'My!"
    ));
    assert!(inserts_one_apostrophe("My!", "'My!"));
    assert!(!inserts_one_apostrophe(
        "Guy's Perdyce My!",
        "Guy's Pendyce 'My!"
    ));
    assert!(!inserts_one_apostrophe(
        "Guy's Perdyce My!",
        "Guy's Perdyce My"
    ));
    assert!(!inserts_one_apostrophe("'My!", "My!"));
}

#[test]
fn three_copies_of_one_letter_join_and_real_words_stay_split() {
    assert_eq!(collapse_repeated_letters("xxx y y y zzz"), "xxx yyy zzz");
    assert_eq!(collapse_repeated_letters("a a"), "a a");
    assert_eq!(
        collapse_repeated_letters("schlafen gehen"),
        "schlafen gehen"
    );
    assert_eq!(
        collapse_repeated_letters("DDD EEE FFF GGG"),
        "DDD EEE FFF GGG"
    );
}

#[test]
fn a_traced_completion_prefers_dauern_when_the_model_agrees() {
    let lm = CharLm::parse(
        &std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fanotes/public/ocr/fanotes-ink/de.fnlm"
        ))
        .expect("language model"),
    )
    .expect("language model");
    let words_file = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fanotes/public/spell/de.words"
    ))
    .expect("words");
    let known: std::collections::HashSet<String> = words_file
        .lines()
        .filter(|word| !word.is_empty())
        .map(|word| word.to_string())
        .collect();
    struct Listed(std::collections::HashSet<String>);
    impl Lexicon for Listed {
        fn contains(&self, word: &str) -> bool {
            self.0.contains(&fold_dict(word))
        }
    }
    let alphabet = lm.alphabet().to_vec();
    let dictionary = Listed(known);
    let words = Words {
        alphabet: &alphabet,
        lexicon: &(),
    };
    let encode = |text: &str| encode_word(&alphabet, text).expect(text);
    let sentence = encode("und wird bis 31. Dezember 2023 dann) heißen. Die Olympischen");
    let (completed, _) = prefer_traced_completion(
        &sentence,
        "und wird bis 31. Dezorbr 2023 dauen) heißen. Die Olgmpislen",
        &words,
        Some(&dictionary),
        Some(&lm),
    );
    let rendered: String = completed
        .iter()
        .map(|&symbol| alphabet[usize::from(symbol) - 1])
        .collect();
    assert_eq!(
        rendered,
        "und wird bis 31. Dezember 2023 dauern) heißen. Die Olympischen"
    );
    let (kept, _) = prefer_traced_completion(
        &encode("Das wird nie enden."),
        "Das wird nixe enden.",
        &words,
        Some(&dictionary),
        Some(&lm),
    );
    let kept_text: String = kept
        .iter()
        .map(|&symbol| alphabet[usize::from(symbol) - 1])
        .collect();
    assert_eq!(kept_text, "Das wird nie enden.");
    let english_lm = CharLm::parse(
        &std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fanotes/public/ocr/fanotes-ink/en.fnlm"
        ))
        .expect("english model"),
    )
    .expect("english model");
    let english_words = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fanotes/public/spell/en.words"
    ))
    .expect("english words");
    let english_known: std::collections::HashSet<String> = english_words
        .lines()
        .filter(|word| !word.is_empty())
        .map(|word| word.to_string())
        .collect();
    let english_dictionary = Listed(english_known);
    let english_alphabet = english_lm.alphabet().to_vec();
    let english = Words {
        alphabet: &english_alphabet,
        lexicon: &(),
    };
    let veda = encode_word(&english_alphabet, "Rig-Veda\". Wadjih;").expect("veda");
    let (kept_veda, _) = prefer_traced_completion(
        &veda,
        "Rig-Veds\". Wodjih;",
        &english,
        Some(&english_dictionary),
        Some(&english_lm),
    );
    let veda_text: String = kept_veda
        .iter()
        .map(|&symbol| english_alphabet[usize::from(symbol) - 1])
        .collect();
    assert_eq!(veda_text, "Rig-Veda\". Wadjih;");
}
