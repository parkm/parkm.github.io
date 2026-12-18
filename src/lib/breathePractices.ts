export type PracticeId = "slow" | "even" | "sigh";

export interface Practice {
  id: PracticeId;
  name: string;
  goodFor: string;
  how: string;
  /** What the studies found, for curious readers. One paragraph each. */
  research: string[];
  sources: { label: string; url: string }[];
}

/** The first practice is the default: what a new visitor gets. */
export const PRACTICES: Practice[] = [
  {
    id: "slow",
    name: "Slow breathing",
    goodFor: "Good for settling down, any time.",
    how: "Follows your own rhythm, then eases it slower with a longer breath out.",
    research: [
      "Breathing slowly, at around six breaths a minute, is the best-studied breathing practice. A review of 223 studies found it strengthens the body's calming response, measured through heart rate, during and after practice. Across 12 trials with 785 adults, breathing practices gave a small to medium drop in stress.",
      "Starting from your own pace and slowing gradually is how clinical breathing programmes do it. Telling people to breathe easily and not too deeply halved the drop in carbon dioxide that causes dizziness in one trial.",
      "The evidence has limits. In the largest placebo-controlled trial, slow breathing did no better than breathing paced at a normal rate, and both groups improved. About five minutes is enough, and coming back over several days matters more than one long session.",
    ],
    sources: [
      {
        label: "Laborde 2022, review of 223 studies",
        url: "https://doi.org/10.1016/j.neubiorev.2022.104711",
      },
      {
        label: "Fincham 2023, analysis of 12 trials",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC9828383/",
      },
      {
        label: "Szulczewski 2019, the not-too-deep instruction",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC6685922/",
      },
      {
        label: "Fincham 2023, placebo-controlled trial",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC10719279/",
      },
      {
        label: "Bentley 2023, what makes practices work",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC10741869/",
      },
    ],
  },
  {
    id: "even",
    name: "Even breathing",
    goodFor: "Good for a simple rhythm that's easy to follow.",
    how: "Follows your own rhythm, then eases it slower with equal breaths in and out.",
    research: [
      "The same slow pace, with the breath in and the breath out the same length. Studies disagree on whether a longer breath out adds anything. One with 64 athletes found a slightly stronger calming response with the longer breath out. Two others found no difference at all.",
      "The slow pace seems to matter most, so pick whichever feels easier.",
    ],
    sources: [
      {
        label: "Laborde 2021, 64 athletes",
        url: "https://www.mdpi.com/2071-1050/13/14/7775",
      },
      {
        label: "Meehan & Shaffer 2024, no difference",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC11310264/",
      },
      {
        label: "Lin 2014, equal breaths at 5.5 a minute",
        url: "https://pubmed.ncbi.nlm.nih.gov/24380741/",
      },
    ],
  },
  {
    id: "sigh",
    name: "Cyclic sighing",
    goodFor: "Something to try for a lift in mood. Five minutes.",
    how: "A breath in through the nose, a small second sip on top, then a long breath out through the mouth, at your own pace.",
    research: [
      "In one small Stanford trial, 30 people did this for five minutes a day for a month. Their mood lifted slightly more than in a group doing mindfulness meditation, and their resting breathing slowed. Anxiety fell equally in both groups.",
      "It is early evidence. A later study of 167 people, not yet published in a journal, did not reproduce the mood effect. Treat it as something to try, not a treatment.",
      "Keep it gentle. Repeated big breaths can leave you lightheaded, and nothing longer than five minutes has been tested, so the session ends there. The trial left out people who were pregnant or had heart disease, glaucoma or seizures.",
    ],
    sources: [
      {
        label: "Balban 2023, the Stanford trial",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC9873947/",
      },
      {
        label: "Boucher & Dixon 2024, the later study",
        url: "https://uwaterloo.ca/psychology-discovery-conference/sites/default/files/uploads/documents/boucher_pdc_2024.pdf",
      },
    ],
  },
];
