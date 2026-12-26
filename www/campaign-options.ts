// Developer options are independent of instrumentation and presentation.
export function parseCampaignOptions(params: URLSearchParams) {
    const enabled = (name: string) => params.get(name) === "1";
    const fixtures = ["testContact", "testSalvage", "testExtraction", "testSalvageApproach", "testCapitalPose"] as const;
    const selected = fixtures.filter(enabled);
    return {
        instrumentation: enabled("test"),
        skipAnimations: enabled("skipAnimations"),
        godMode: enabled("godMode"),
        epicLoot: enabled("epicLoot"),
        noEnemies: enabled("noEnemies"),
        testFleet: enabled("testFleet"),
        fixture: selected[0],
        conflictingFixtures: selected.length > 1,
    };
}
export const campaignOptions = () => parseCampaignOptions(new URLSearchParams(location.search));
