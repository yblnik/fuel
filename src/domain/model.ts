export const clients = ['chatgpt', 'chatgpt-gpt', 'claude', 'pwa', 'import'] as const;
export type Client = (typeof clients)[number];

export const bases = ['raw', 'dry', 'cooked', 'drained', 'as_sold'] as const;
export type Basis = (typeof bases)[number];

export const foodSources = ['label', 'label_comparable', 'estimate'] as const;
export const slots = ['breakfast', 'school_1', 'school_2', 'lunch', 'snack', 'dinner', 'dessert', 'other'] as const;
export const confidences = ['label_weighed', 'label_estimated_portion', 'photo_estimate', 'guess'] as const;
export const statuses = ['planned', 'pending', 'eaten', 'skipped', 'partially_eaten'] as const;
export const countedStatuses = ['eaten', 'partially_eaten'] as const;
export const groceryStatuses = ['needed', 'bought'] as const;

export type RecipeIngredient = { food_id: string; grams: number; basis: Basis };
export type DuplicateWarning = { entry_id: string; similar_entry_id: string };
