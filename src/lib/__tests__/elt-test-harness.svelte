<script lang="ts">
	// Test harness — replicates the root-layout provider wiring the app
	// guarantees at runtime (src/routes/+layout.svelte:42): every ELT in
	// production renders inside a Tooltip.Provider.
	import * as Tooltip from "@primebrick/ui/components/tooltip";
	import EntityListTable from "../components/entity-list-table/EntityListTable.svelte";

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- harness di test: le props ELT sono eterogenee per costruzione, il tipo preciso e` dei singoli spec
	let { tableProps }: { tableProps: any } = $props();
</script>

<Tooltip.Provider delayDuration={0} skipDelayDuration={0}>
	<EntityListTable {...tableProps} />
</Tooltip.Provider>
