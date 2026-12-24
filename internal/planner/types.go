package planner

// The values the database and the snapshot share. The schema refuses any other.
const (
	RoleAdmin  = "admin"
	RoleMember = "member"

	SlotBreakfast = "breakfast"
	SlotMain      = "main"
	SlotOther     = "other"

	MarkLove  = "love"
	MarkFine  = "fine"
	MarkNever = "never"

	PlaceFridge  = "fridge"
	PlaceFreezer = "freezer"
	PlacePantry  = "pantry"

	KindCount = "count"
	KindLevel = "level"

	LevelNone       = "none"
	LevelAlmostNone = "almost-none"
	LevelLittle     = "little"
	LevelSome       = "some"
	LevelPlenty     = "plenty"

	StandingEnough        = "enough"
	StandingBuyMore       = "buy-more"
	StandingMightRunShort = "might-run-short"
	StandingNotInPlan     = "not-in-plan"

	ListMarket   = "market"
	ListDelivery = "delivery"
	ListTopUp    = "topup"

	StateEaten   = "eaten"
	StateSkipped = "skipped"
)

// Snapshot is the whole household as one person may see it. Dates are written 2006-01-02.
// No list in it is ever null.
type Snapshot struct {
	// Epoch is new each time the program starts. Only within one do revisions compare: a
	// restored database counts from where its backup did.
	Epoch    string `json:"epoch"`
	Revision int64  `json:"revision"`
	Today    string `json:"today"`
	// TimeZone is the household's, whose clock dates the day; empty means UTC.
	TimeZone string `json:"timeZone"`
	DaysFrom string `json:"daysFrom"`
	DaysTo   string `json:"daysTo"`
	// Days holds every date from DaysFrom to DaysTo, in order.
	Days []Day `json:"days"`
	Me   Me    `json:"me"`
	// People is in the order they joined.
	People []Person `json:"people"`
	// Dishes is in name order, then id.
	Dishes []Dish `json:"dishes"`
	// Taste is the person's own marks, in dish id order.
	Taste []Taste `json:"taste"`
	// Supplements is in name order, then id.
	Supplements []Supplement `json:"supplements"`
	// Lists is market, delivery, top-up.
	Lists []List `json:"lists"`
	// Shop is in name order, then row.
	Shop []ShopRow `json:"shop"`
	// Kitchen is in name order, then id.
	Kitchen []KitchenItem `json:"kitchen"`
	// Eaten is the person's own records of the days sent up to today, in date order, a day's meals
	// and then its extras.
	Eaten []Eaten `json:"eaten"`
}

// Eaten is one person's record of a meal of a day, or of something extra.
type Eaten struct {
	// ID is the date, a colon and the slot for a meal.
	ID   string `json:"id"`
	Date string `json:"date"`
	// Slot is null for an extra.
	Slot *string `json:"slot"`
	// Mark is new on every write, so that a sender can name the record it saw.
	Mark  string `json:"mark"`
	State string `json:"state"` // eaten or skipped
	// Dish is null for food typed in.
	Dish    *string `json:"dish"`
	Name    string  `json:"name"`
	Portion float64 `json:"portion"`
	// Food is one portion as it was when recorded, null for a skipped meal.
	Food *Food `json:"food"`
	// Planned is what the plan had then, null for an extra and where it had nothing.
	Planned *Planned `json:"planned"`
}

// Food holds the figures of one portion.
type Food struct {
	Kcal     *float64           `json:"kcal"`
	Protein  *float64           `json:"protein"`
	Fibre    *float64           `json:"fibre"`
	Fat      *float64           `json:"fat"`
	Carb     *float64           `json:"carb"`
	Vitamins map[string]float64 `json:"vitamins"`
}

// Planned is the dish a meal was to be.
type Planned struct {
	Dish string   `json:"dish"`
	Name string   `json:"name"`
	Kcal *float64 `json:"kcal"`
}

// Day is one date's meals, breakfast, main, other.
type Day struct {
	Date  string `json:"date"`
	Meals []Meal `json:"meals"`
}

// Meal is the dish on one slot of a day.
type Meal struct {
	Slot string `json:"slot"`
	Dish string `json:"dish"`
}

// Me is what only the person themselves is sent.
type Me struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Email    string   `json:"email"`
	TimeZone string   `json:"timeZone"`
	Role     string   `json:"role"`
	Settings Settings `json:"settings"`
	Body     *Body    `json:"body"`
	// Overrides are the targets the person set in place of the suggested ones.
	Overrides Targets `json:"overrides"`
}

// Settings are a person's choices about the screens.
type Settings struct {
	Appearance string `json:"appearance"` // system, light or dark
	WeekStart  string `json:"weekStart"`  // monday or sunday
}

// Body is what a person says about their body.
type Body struct {
	Sex      string   `json:"sex"` // female or male
	Age      int      `json:"age"`
	HeightCm float64  `json:"heightCm"`
	WeightKg float64  `json:"weightKg"`
	Activity int      `json:"activity"` // 0, mostly sitting, to 4
	Aim      string   `json:"aim"`      // lose, maintain or gain
	Pace     *float64 `json:"pace"`     // kg a week
}

// Targets are a day's aims, each null until known.
type Targets struct {
	Kcal    *int `json:"kcal"`
	Protein *int `json:"protein"`
	Fibre   *int `json:"fibre"`
}

// Person is what every member may see of another.
type Person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Picture is the address the picture is served from.
	Picture *string `json:"picture"`
	Role    string  `json:"role"`
	Targets Targets `json:"targets"`
}

// Dish holds the figures of one portion.
type Dish struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	OneLine   string   `json:"oneLine"`
	Serves    *int     `json:"serves"`
	CookMin   *int     `json:"cookMin"`
	Kcal      *float64 `json:"kcal"`
	Protein   *float64 `json:"protein"`
	Fibre     *float64 `json:"fibre"`
	Fat       *float64 `json:"fat"`
	Carb      *float64 `json:"carb"`
	Estimated bool     `json:"estimated"`
	// Vitamins maps a nutrient's key to what one portion holds; {} when unknown.
	Vitamins map[string]float64 `json:"vitamins"`
	// Ingredients and Steps are in the dish's own order.
	Ingredients []Ingredient `json:"ingredients"`
	Steps       []string     `json:"steps"`
	// Suits is in the order breakfast, main, other.
	Suits   []string `json:"suits"`
	Removed bool     `json:"removed"`
	// NewToYou is true for a dish Claude added, while no meal on a day before today has used it.
	NewToYou bool `json:"newToYou"`
}

// Ingredient is a line of a dish, its amount as typed.
type Ingredient struct {
	Name   string `json:"name"`
	Amount string `json:"amount"`
}

// Taste is the person's own mark on a dish.
type Taste struct {
	Dish string `json:"dish"`
	Mark string `json:"mark"`
}

// Supplement is one the household has.
type Supplement struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Serving string  `json:"serving"`
	PerDay  float64 `json:"perDay"`
	Colour  int     `json:"colour"`
	// Amounts maps a nutrient's key to what one serving holds.
	Amounts map[string]float64 `json:"amounts"`
	// Takers holds person ids, in the order of People.
	Takers []string `json:"takers"`
}

// List is one of the three shopping lists.
type List struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Day  string `json:"day"`
}

// ShopRow is one line to buy. Amount and Unit are shown as they stand, a space between.
type ShopRow struct {
	Row    string `json:"row"`
	Name   string `json:"name"`
	Amount string `json:"amount"`
	Unit   string `json:"unit"`
	// Buy is what to buy for it, the usual pack that holds the amount, and what a tick names. It is
	// the amount itself once ticked, and where no planned meal asks for any.
	Buy    string `json:"buy"`
	List   string `json:"list"`
	Ticked bool   `json:"ticked"`
	Added  bool   `json:"added"`
	// AddedAmount is what of Amount was added by hand, as shop.add takes it: empty where it was added
	// without one, and null where nothing added is left to buy.
	AddedAmount *string `json:"addedAmount"`
	// Needs is in date order, then dish name.
	Needs []Need `json:"needs"`
}

// Need is a planned meal that asks for a row.
type Need struct {
	Date     string `json:"date"`
	DishID   string `json:"dishId"`
	DishName string `json:"dishName"`
}

// KitchenItem is something at home, counted or kept by level.
type KitchenItem struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Place   string `json:"place"`
	UseSoon bool   `json:"useSoon"`
	Kind    string `json:"kind"`
	// Amount is in Unit, and null for an item kept by level.
	Amount *float64 `json:"amount"`
	Unit   string   `json:"unit"`
	// Level is null for a counted item.
	Level *string `json:"level"`
	// Need is what the plan uses, as shown, and null when it uses none.
	Need     *string `json:"need"`
	Standing string  `json:"standing"`
}
